const express = require('express');
const router = express.Router();
const {
  scannerQRCode,
  getSoldeClient,
  historiqueEntreprise,
  historiqueClient
} = require('../controllers/transactionController');
const { verifyToken } = require('../middleware/auth');

// Entreprise scanne le QR code d'un client
router.post('/scanner', verifyToken, scannerQRCode);
router.get('/solde', verifyToken, getSoldeClient);

// Historique des transactions
router.get('/entreprise/historique', verifyToken, historiqueEntreprise);
router.get('/client/historique', verifyToken, historiqueClient);

module.exports = router;