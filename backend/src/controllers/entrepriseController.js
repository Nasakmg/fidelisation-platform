const pool = require('../config/db');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const {
  televerserIconeEntreprise,
  supprimerIconeEntreprise
} = require('../config/firebaseAdmin');

// Inscription entreprise
const inscrireEntreprise = async (req, res) => {
  const { nom, email, telephone, mot_de_passe, secteur, adresse, pays } = req.body;
  const emailNormalise = String(email || '').trim().toLowerCase();
  
  // Déterminer la devise selon le pays
  const { getDevise } = require('../config/devises');
  const deviseInfo = getDevise(pays || 'Sénégal');

  try {
    const existe = await pool.query(
      'SELECT id FROM entreprises WHERE LOWER(TRIM(email)) = $1', [emailNormalise]
    );
    if (existe.rows.length > 0) {
      return res.status(400).json({ message: '❌ Email déjà utilisé' });
    }

    const hash = await bcrypt.hash(String(mot_de_passe), 10);

    const result = await pool.query(
      `INSERT INTO entreprises (nom, email, telephone, mot_de_passe, secteur, adresse, pays, devise, symbole_devise)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) 
      RETURNING id, nom, email, secteur, plan_abonnement, pays, devise, symbole_devise, notification_icon`,
          [nom, emailNormalise, telephone, hash, secteur, adresse,
       pays || 'Sénégal', deviseInfo.code, deviseInfo.symbole]
    );

    const entreprise = result.rows[0];
    const token = jwt.sign(
      { id: entreprise.id, role: 'entreprise' },
      process.env.JWT_SECRET,
      { expiresIn: '7d' }
    );

    res.status(201).json({
      message: '✅ Entreprise créée avec succès !',
      token,
      entreprise
    });

  } catch (err) {
    res.status(500).json({ message: '❌ Erreur serveur', error: err.message });
  }
};

// Connexion entreprise
const connecterEntreprise = async (req, res) => {
  const { email, mot_de_passe } = req.body;
  const emailNormalise = String(email || '').trim().toLowerCase();

  try {
    if (!emailNormalise || !mot_de_passe) {
      return res.status(400).json({ message: '❌ Email et mot de passe requis' });
    }

    const result = await pool.query(
      'SELECT * FROM entreprises WHERE LOWER(TRIM(email)) = $1', [emailNormalise]
    );

    if (result.rows.length === 0) {
      return res.status(400).json({ message: '❌ Email ou mot de passe incorrect' });
    }

    const entreprise = result.rows[0];
    const valide = await bcrypt.compare(mot_de_passe, entreprise.mot_de_passe);

    if (!valide) {
      return res.status(400).json({ message: '❌ Email ou mot de passe incorrect' });
    }

    const token = jwt.sign(
      { id: entreprise.id, role: 'entreprise' },
      process.env.JWT_SECRET,
      { expiresIn: '7d' }
    );

    res.json({
      message: '✅ Connexion réussie !',
      token,
      entreprise: {
        id: entreprise.id,
        nom: entreprise.nom,
        email: entreprise.email,
        secteur: entreprise.secteur,
        plan_abonnement: entreprise.plan_abonnement,
        pays: entreprise.pays,
        devise: entreprise.devise,
        symbole_devise: entreprise.symbole_devise,
        notification_icon: entreprise.notification_icon
      }
    });

  } catch (err) {
    res.status(500).json({ message: '❌ Erreur serveur', error: err.message });
  }
};

const getNotificationIcon = async (req, res) => {
  if (req.user?.role !== 'entreprise') {
    return res.status(403).json({ message: '❌ Accès réservé aux entreprises' });
  }

  try {
    const result = await pool.query(
      'SELECT notification_icon FROM entreprises WHERE id = $1',
      [req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: '❌ Entreprise introuvable' });
    }
    return res.json({ notification_icon: result.rows[0].notification_icon });
  } catch (err) {
    return res.status(500).json({ message: '❌ Erreur serveur', error: err.message });
  }
};

const mettreAJourNotificationIcon = async (req, res) => {
  if (req.user?.role !== 'entreprise') {
    return res.status(403).json({ message: '❌ Accès réservé aux entreprises' });
  }

  const icon = typeof req.body.notification_icon === 'string'
    ? req.body.notification_icon.trim()
    : '';
  let iconUrl;
  try {
    iconUrl = new URL(icon);
  } catch {}
  if (icon && (icon.length > 2048 || iconUrl?.protocol !== 'https:')) {
    return res.status(400).json({ message: '❌ Fournissez une URL HTTPS valide (2048 caractères maximum)' });
  }

  try {
    const result = await pool.query(
      `UPDATE entreprises SET notification_icon = $1
       WHERE id = $2
       RETURNING notification_icon`,
      [icon || null, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: '❌ Entreprise introuvable' });
    }
    return res.json({
      message: '✅ Icône de notification mise à jour',
      notification_icon: result.rows[0].notification_icon
    });
  } catch (err) {
    return res.status(500).json({ message: '❌ Erreur serveur', error: err.message });
  }
};

const televerserNotificationIcon = async (req, res) => {
  if (req.user?.role !== 'entreprise') {
    return res.status(403).json({ message: '❌ Accès réservé aux entreprises' });
  }

  const image = req.body;
  if (!Buffer.isBuffer(image) || image.length === 0) {
    return res.status(400).json({ message: '❌ Sélectionnez une image PNG, JPEG ou WebP' });
  }
  if (image.length > 2 * 1024 * 1024) {
    return res.status(413).json({ message: '❌ L’image ne doit pas dépasser 2 Mo' });
  }

  let contentType;
  if (
    image.length >= 8
    && image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  ) {
    contentType = 'image/png';
  } else if (image.length >= 3 && image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff) {
    contentType = 'image/jpeg';
  } else if (
    image.length >= 12
    && image.toString('ascii', 0, 4) === 'RIFF'
    && image.toString('ascii', 8, 12) === 'WEBP'
  ) {
    contentType = 'image/webp';
  } else {
    return res.status(400).json({ message: '❌ Format d’image invalide (PNG, JPEG ou WebP)' });
  }

  let uploadedIcon;
  try {
    uploadedIcon = await televerserIconeEntreprise(req.user.id, image, contentType);
    const result = await pool.query(
      `UPDATE entreprises SET notification_icon = $1
       WHERE id = $2
       RETURNING notification_icon`,
      [uploadedIcon.url, req.user.id]
    );

    if (result.rows.length === 0) {
      await supprimerIconeEntreprise(uploadedIcon.objectPath);
      return res.status(404).json({ message: '❌ Entreprise introuvable' });
    }

    return res.json({
      message: '✅ Image téléversée et enregistrée',
      notification_icon: result.rows[0].notification_icon
    });
  } catch (err) {
    if (uploadedIcon?.objectPath) {
      try {
        await supprimerIconeEntreprise(uploadedIcon.objectPath);
      } catch (deleteError) {
        console.error('Échec suppression de l’icône non enregistrée:', deleteError.message);
      }
    }
    console.error('❌ Erreur téléversement icône:', err.message);
    return res.status(500).json({ message: '❌ Téléversement de l’image impossible', error: err.message });
  }
};

// Liste des clients de l'entreprise
const getClients = async (req, res) => {
  const entreprise_id = req.user.id;

  try {
    const result = await pool.query(
      `SELECT DISTINCT c.id, c.nom, c.prenom, c.email, c.telephone,
              c.qr_code, COALESCE(SUM(t.points_gagnes), 0)::integer as points_total, c.created_at,
              COUNT(DISTINCT t.id) FILTER (WHERE t.type_achat IS DISTINCT FROM 'Réduction fidélité') as nombre_achats,
              COALESCE(SUM(t.montant), 0) as total_depense,
              MAX(t.created_at) FILTER (WHERE t.type_achat IS DISTINCT FROM 'Réduction fidélité') as dernier_achat
       FROM clients c
       LEFT JOIN transactions t
         ON c.id = t.client_id AND t.entreprise_id = $1
       LEFT JOIN client_entreprise ce
         ON c.id = ce.client_id AND ce.entreprise_id = $1
       WHERE t.entreprise_id = $1 OR ce.entreprise_id = $1
       GROUP BY c.id
       ORDER BY total_depense DESC`,
      [entreprise_id]
    );

    res.json({
      total: result.rows.length,
      clients: result.rows
    });

  } catch (err) {
    res.status(500).json({ message: '❌ Erreur serveur', error: err.message });
  }
};

// Supprimer un lien client-entreprise pour l'entreprise authentifiée
const supprimerClientEntreprise = async (req, res) => {
  const entreprise_id = req.user.id;
  const { id: client_id } = req.params;

  if (!req.user || req.user.role !== 'entreprise') {
    return res.status(403).json({ message: '❌ Accès refusé' });
  }

  try {
    const clientId = Number(client_id);
    if (!clientId || Number.isNaN(clientId)) {
      return res.status(400).json({ message: '❌ ID client invalide' });
    }

    const result = await pool.query(
      `DELETE FROM client_entreprise
       WHERE client_id = $1 AND entreprise_id = $2
       RETURNING client_id`,
      [clientId, entreprise_id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        message: '❌ Lien client-entreprise introuvable'
      });
    }

    res.json({
      message: `✅ Client ${clientId} retiré de l'entreprise ${entreprise_id}`
    });
  } catch (err) {
    res.status(500).json({ message: '❌ Erreur serveur', error: err.message });
  }
};

module.exports = {
  inscrireEntreprise,
  connecterEntreprise,
  getClients,
  supprimerClientEntreprise,
  getNotificationIcon,
  mettreAJourNotificationIcon,
  televerserNotificationIcon
};
