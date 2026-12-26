// =============================================================================
//  Layer 3 Helper: Strict JSON object body parser (issue #441)
// =============================================================================

import express from 'express';

/**
 * Rejects non-plain-object JSON bodies (e.g. `null`, arrays, primitives) with HTTP 400.
 * Leaves `undefined` (requests without JSON body/content-type) untouched.
 */
export function requirePlainJsonObject(req, res, next) {
  if (req.body !== undefined && (req.body === null || typeof req.body !== 'object' || Array.isArray(req.body))) {
    return res.status(400).json({ error: 'Tělo požadavku musí být JSON objekt.' });
  }
  return next();
}

/**
 * Returns `[express.json(options), requirePlainJsonObject]` middleware pair.
 * @param {import('express').OptionsJson} [options]
 */
export function jsonObject(options) {
  return [express.json(options), requirePlainJsonObject];
}
