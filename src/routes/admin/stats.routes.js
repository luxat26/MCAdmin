import express from 'express';
import { allRegistrations, allForms } from '../../db.js';
import { withPublicBedLabels } from '../../db/repos/catalog-usage.repo.js';
import { withShownPaymentStatus } from '../../domain/payment-status.js';
import { computeStats } from '../../stats.js';
import { getCatalogStatsMeta } from '../../services/catalog-options.service.js';
import { requirePermission } from './middleware.js';

export const statsRouter = express.Router();

// ========================================================= STATISTIKY ====
statsRouter.get('/stats', requirePermission('canStats', 'Nemáte oprávnění k prohlížení statistik.'), (req, res) => {
  const formIdParam = req.query.formId || req.query.form_id;
  const formId = formIdParam && formIdParam !== 'all' ? Number(formIdParam) : null;

  // Načteme záznamy pro daný formulář nebo celou databázi
  const records = allRegistrations(formId).map(withShownPaymentStatus);

  const stats = computeStats({
    // Převod společné místnosti vyžaduje objekt; bez jeho práva nesmí výsledek
    // statistik záviset na skrytém sloupci (ADR-003).
    records: req.perms.columns.includes('accommodation_house')
      ? withPublicBedLabels(records)
      : records,
    allowedColumns: req.perms.columns,
    catalogMeta: getCatalogStatsMeta(formId),
    customQuery: {
      groupBy: req.query.groupBy,
      ageMin: req.query.ageMin,
      ageMax: req.query.ageMax,
      gender: req.query.gender,
      city: req.query.city,
      search: req.query.q || req.query.search,
    }
  });

  const forms = allForms();
  res.json({
    ok: true,
    formId: formId || 'all',
    forms,
    stats
  });
});
