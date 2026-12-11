const express = require('express');
const db = require('../database');
const authMiddleware = require('../middleware/auth');

const router = express.Router();

const PREDICTABLE_FUNDERS = ['CG', 'SFF', 'Manifund'];
const MAX_AMOUNT = 1e11;

function validAmount(value) {
  if (value === '' || value === null || value === undefined) return null;
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 && amount <= MAX_AMOUNT ? amount : null;
}

router.post('/', authMiddleware, (req, res) => {
  const { organizationId, funder, predictionYear, predictedAmount } = req.body;
  const userId = req.userId;

  if (!organizationId || !funder || !predictionYear || predictedAmount === undefined) {
    return res.status(400).json({ error: 'All fields are required' });
  }
  if (!PREDICTABLE_FUNDERS.includes(funder)) {
    return res.status(400).json({ error: 'Choose Coefficient Giving, SFF or Manifund as the funder' });
  }
  const year = Number(predictionYear);
  const currentYear = new Date().getUTCFullYear();
  if (!Number.isInteger(year) || year <= currentYear || year > currentYear + 5) {
    return res.status(400).json({
      error: `Predictions can be made for ${currentYear + 1} through ${currentYear + 5}`,
    });
  }
  const amount = validAmount(predictedAmount);
  if (amount === null) {
    return res.status(400).json({ error: 'Predicted amount must be a number of dollars, $0 or more' });
  }

  db.get('SELECT id FROM organizations WHERE id = ?', [organizationId], (orgErr, org) => {
    if (orgErr) {
      return res.status(500).json({ error: 'Failed to create prediction' });
    }
    if (!org) {
      return res.status(404).json({ error: 'Organization not found' });
    }

    const query = `
      INSERT INTO predictions (user_id, organization_id, funder, prediction_year, predicted_amount)
      VALUES (?, ?, ?, ?, ?)
    `;

    db.run(query, [userId, org.id, funder, year, amount], function onInsert(err) {
      if (err) {
        if (err.message.includes('UNIQUE')) {
          return res.status(400).json({
            error: 'You already have a prediction for this organization, funder and year',
          });
        }
        return res.status(500).json({ error: 'Failed to create prediction' });
      }

      res.status(201).json({
        id: this.lastID,
        userId,
        organizationId: org.id,
        funder,
        predictionYear: year,
        predictedAmount: amount,
      });
    });
  });
});

router.get('/user/:userId', (req, res) => {
  const query = `
    SELECT
      p.*,
      o.name as organization_name
    FROM predictions p
    JOIN organizations o ON p.organization_id = o.id
    WHERE p.user_id = ?
    ORDER BY p.prediction_year DESC, p.prediction_date DESC
  `;

  db.all(query, [req.params.userId], (err, rows) => {
    if (err) {
      return res.status(500).json({ error: 'Failed to fetch predictions' });
    }
    res.json(rows);
  });
});

router.get('/my-predictions', authMiddleware, (req, res) => {
  const query = `
    SELECT
      p.*,
      o.name as organization_name,
      o.funder as organization_funder
    FROM predictions p
    JOIN organizations o ON p.organization_id = o.id
    WHERE p.user_id = ?
    ORDER BY p.prediction_year DESC, p.prediction_date DESC
  `;

  db.all(query, [req.userId], (err, rows) => {
    if (err) {
      return res.status(500).json({ error: 'Failed to fetch predictions' });
    }
    res.json(rows);
  });
});

router.put('/:id', authMiddleware, (req, res) => {
  const predictedAmount = validAmount(req.body.predictedAmount);
  const userId = req.userId;

  if (predictedAmount === null) {
    return res.status(400).json({ error: 'Predicted amount must be a number of dollars, $0 or more' });
  }

  db.get('SELECT * FROM predictions WHERE id = ?', [req.params.id], (err, prediction) => {
    if (err) {
      return res.status(500).json({ error: 'Failed to fetch prediction' });
    }

    if (!prediction) {
      return res.status(404).json({ error: 'Prediction not found' });
    }

    if (prediction.user_id !== userId) {
      return res.status(403).json({ error: 'Not authorized' });
    }

    if (prediction.resolved) {
      return res.status(400).json({ error: 'Cannot update resolved prediction' });
    }

    db.run(
      'UPDATE predictions SET predicted_amount = ? WHERE id = ?',
      [predictedAmount, req.params.id],
      (err) => {
        if (err) {
          return res.status(500).json({ error: 'Failed to update prediction' });
        }
        res.json({ id: req.params.id, predictedAmount });
      }
    );
  });
});

router.delete('/:id', authMiddleware, (req, res) => {
  const userId = req.userId;

  db.get('SELECT * FROM predictions WHERE id = ?', [req.params.id], (err, prediction) => {
    if (err) {
      return res.status(500).json({ error: 'Failed to fetch prediction' });
    }

    if (!prediction) {
      return res.status(404).json({ error: 'Prediction not found' });
    }

    if (prediction.user_id !== userId) {
      return res.status(403).json({ error: 'Not authorized' });
    }

    if (prediction.resolved) {
      return res.status(400).json({ error: 'Cannot delete resolved prediction' });
    }

    db.run('DELETE FROM predictions WHERE id = ?', [req.params.id], (err) => {
      if (err) {
        return res.status(500).json({ error: 'Failed to delete prediction' });
      }
      res.json({ message: 'Prediction deleted' });
    });
  });
});

module.exports = router;
