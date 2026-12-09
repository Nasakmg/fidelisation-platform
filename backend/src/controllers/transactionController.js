const pool = require('../config/db');
const { getDevise } = require('../config/devises');

const scannerQRCode = async (req, res) => {
  if (req.user?.role !== 'entreprise') {
    return res.status(403).json({ message: '❌ Action réservée aux entreprises' });
  }

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const qr_code = typeof body.qr_code === 'string' ? body.qr_code.trim() : '';
  const montant = Math.round((Number(body.montant) + Number.EPSILON) * 100) / 100;
  const type_achat = typeof body.type_achat === 'string' ? body.type_achat.trim() : '';
  const points_a_utiliser = Number(body.points_a_utiliser || 0);
  const reduction = Math.round((Number(body.reduction || 0) + Number.EPSILON) * 100) / 100;
  const entreprise_id = req.user.id;

  if (!qr_code || !type_achat || type_achat.length > 100 || type_achat === 'Réduction fidélité') {
    return res.status(400).json({ message: '❌ QR code et type d’achat requis' });
  }
  if (!Number.isFinite(montant) || montant <= 0 || montant > 99999999.99) {
    return res.status(400).json({ message: '❌ Montant d’achat invalide' });
  }
  if (!Number.isSafeInteger(points_a_utiliser) || points_a_utiliser < 0 || points_a_utiliser > 2147483647) {
    return res.status(400).json({ message: '❌ Nombre de points à utiliser invalide' });
  }
  if (!Number.isFinite(reduction) || reduction < 0 || reduction > montant) {
    return res.status(400).json({ message: '❌ Réduction invalide : elle doit être positive et ne pas dépasser l’achat' });
  }
  if ((points_a_utiliser === 0) !== (reduction === 0)) {
    return res.status(400).json({ message: '❌ Indiquez à la fois les points utilisés et la réduction correspondante' });
  }

  let dbClient;
  let transactionActive = false;
  try {
    dbClient = await pool.connect();
    await dbClient.query('BEGIN');
    transactionActive = true;

    const clientResult = await dbClient.query(
      'SELECT id, nom, prenom, qr_code FROM clients WHERE qr_code = $1 FOR UPDATE',
      [qr_code]
    );

    if (clientResult.rows.length === 0) {
      await dbClient.query('ROLLBACK');
      transactionActive = false;
      return res.status(404).json({ message: '❌ Client introuvable' });
    }

    const client = clientResult.rows[0];

    const entrepriseResult = await dbClient.query(
      'SELECT pays, devise, symbole_devise FROM entreprises WHERE id = $1',
      [entreprise_id]
    );
    if (entrepriseResult.rows.length === 0) {
      await dbClient.query('ROLLBACK');
      transactionActive = false;
      return res.status(404).json({ message: '❌ Entreprise introuvable' });
    }

    const entreprise = entrepriseResult.rows[0];
    const deviseInfo = getDevise(entreprise?.pays || 'Sénégal');

    if (points_a_utiliser > 0) {
      const soldeResult = await dbClient.query(
        `SELECT COALESCE(SUM(points_gagnes), 0)::integer AS points_disponibles
         FROM transactions
         WHERE client_id = $1 AND entreprise_id = $2`,
        [client.id, entreprise_id]
      );
      const pointsDisponibles = soldeResult.rows[0].points_disponibles;
      if (points_a_utiliser > pointsDisponibles) {
        await dbClient.query('ROLLBACK');
        transactionActive = false;
        return res.status(400).json({
          message: `❌ Solde insuffisant : ${pointsDisponibles} point(s) disponible(s) dans cette boutique`,
          points_disponibles: pointsDisponibles
        });
      }
    }

    const montantApresReduction = montant - reduction;
    let points_gagnes;
    if (deviseInfo.code === 'EUR') {
      points_gagnes = Math.floor(montantApresReduction * 10);
    } else if (deviseInfo.code === 'MAD') {
      points_gagnes = Math.floor(montantApresReduction);
    } else {
      points_gagnes = Math.floor(montantApresReduction / 100);
    }

    await dbClient.query(
      `INSERT INTO client_entreprise (client_id, entreprise_id)
       VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [client.id, entreprise_id]
    );
    await dbClient.query(
      `INSERT INTO transactions (client_id, entreprise_id, montant, points_gagnes, type_achat)
       VALUES ($1, $2, $3, $4, $5)`,
      [client.id, entreprise_id, montant, points_gagnes, type_achat]
    );

    if (points_a_utiliser > 0) {
      await dbClient.query(
        `INSERT INTO transactions (client_id, entreprise_id, montant, points_gagnes, type_achat)
         VALUES ($1, $2, $3, $4, $5)`,
        [client.id, entreprise_id, -reduction, -points_a_utiliser, 'Réduction fidélité']
      );
    }

    const updatedClient = await dbClient.query(
      `UPDATE clients
       SET points_total = (
         SELECT COALESCE(SUM(points_gagnes), 0)::integer
         FROM transactions
         WHERE client_id = $1
       )
       WHERE id = $1
       RETURNING id, nom, prenom, points_total, qr_code`,
      [client.id]
    );
    const soldeBoutique = await dbClient.query(
      `SELECT COALESCE(SUM(points_gagnes), 0)::integer AS points_total
       FROM transactions
       WHERE client_id = $1 AND entreprise_id = $2`,
      [client.id, entreprise_id]
    );

    await dbClient.query('COMMIT');
    transactionActive = false;

    res.json({
      message: points_a_utiliser > 0
        ? '✅ Réduction appliquée et achat enregistré'
        : '✅ Points ajoutés avec succès !',
      client: updatedClient.rows[0],
      points_gagnes,
      points_utilises: points_a_utiliser,
      reduction,
      montant_apres_reduction: montantApresReduction,
      points_boutique_total: soldeBoutique.rows[0].points_total,
      nouveau_total: updatedClient.rows[0].points_total,
      devise: deviseInfo.symbole,
      montant_formate: `${montantApresReduction.toLocaleString()} ${deviseInfo.symbole}`
    });

  } catch (err) {
    if (dbClient && transactionActive) {
      try {
        await dbClient.query('ROLLBACK');
      } catch (rollbackError) {
        console.error('❌ Erreur annulation de transaction:', rollbackError.message);
      }
    }
    console.error('❌ Erreur scan/échange de points:', err.message);
    res.status(500).json({ message: '❌ Erreur serveur', error: err.message });
  } finally {
    if (dbClient) dbClient.release();
  }
};

const getSoldeClient = async (req, res) => {
  if (req.user?.role !== 'entreprise') {
    return res.status(403).json({ message: '❌ Action réservée aux entreprises' });
  }

  const qr_code = typeof req.query.qr_code === 'string' ? req.query.qr_code.trim() : '';
  if (!qr_code) {
    return res.status(400).json({ message: '❌ QR code client requis' });
  }

  try {
    const clientResult = await pool.query(
      'SELECT id, nom, prenom FROM clients WHERE qr_code = $1',
      [qr_code]
    );
    if (clientResult.rows.length === 0) {
      return res.status(404).json({ message: '❌ Client introuvable' });
    }

    const client = clientResult.rows[0];
    const soldeResult = await pool.query(
      `SELECT COALESCE(SUM(points_gagnes), 0)::integer AS points_disponibles
       FROM transactions
       WHERE client_id = $1 AND entreprise_id = $2`,
      [client.id, req.user.id]
    );

    return res.json({
      client: { nom: client.nom, prenom: client.prenom },
      points_disponibles: soldeResult.rows[0].points_disponibles
    });
  } catch (err) {
    console.error('❌ Erreur lecture solde client:', err.message);
    return res.status(500).json({ message: '❌ Impossible de vérifier le solde du client' });
  }
};

const historiqueEntreprise = async (req, res) => {
  const entreprise_id = req.user.id;
  try {
    const result = await pool.query(
      `SELECT t.id, t.montant, t.points_gagnes, t.type_achat, t.created_at,
              c.nom, c.prenom, c.qr_code,
              e.devise, e.symbole_devise
       FROM transactions t
       JOIN clients c ON t.client_id = c.id
       JOIN entreprises e ON t.entreprise_id = e.id
       WHERE t.entreprise_id = $1
       ORDER BY t.created_at DESC`,
      [entreprise_id]
    );
    res.json({ total_transactions: result.rows.length, transactions: result.rows });
  } catch (err) {
    res.status(500).json({ message: '❌ Erreur serveur', error: err.message });
  }
};

const historiqueClient = async (req, res) => {
  const client_id = req.user.id;
  try {
    const result = await pool.query(
      `SELECT t.id, t.montant, t.points_gagnes, t.type_achat, t.created_at,
              e.nom as entreprise_nom, e.symbole_devise
       FROM transactions t
       JOIN entreprises e ON t.entreprise_id = e.id
       WHERE t.client_id = $1
       ORDER BY t.created_at DESC`,
      [client_id]
    );
    const clientResult = await pool.query(
      'SELECT points_total FROM clients WHERE id = $1',
      [client_id]
    );
    res.json({
      points_total: clientResult.rows[0].points_total,
      total_transactions: result.rows.length,
      transactions: result.rows
    });
  } catch (err) {
    res.status(500).json({ message: '❌ Erreur serveur', error: err.message });
  }
};

module.exports = { scannerQRCode, getSoldeClient, historiqueEntreprise, historiqueClient };