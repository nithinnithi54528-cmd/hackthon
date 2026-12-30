const express = require('express');
const { authenticate } = require('../middleware/auth');
const { upload, verifyUploadedFile } = require('../middleware/upload');
const {
  AI_DISCLAIMER,
  categorizeObservation,
  detectInconsistencies,
  detectUnusualPatterns,
  compareCheckPostPerformance,
  runOcrExtraction,
} = require('../services/ai');
const { safeInt } = require('../middleware/validate');
const { createWorker } = require('tesseract.js');
const sharp = require('sharp');
const fs = require('node:fs');
const path = require('node:path');

const router = express.Router();
router.use(authenticate);

// Vehicle plate/document candidate extraction (Tesseract image text plus text/filename hints)
router.post('/ocr', upload.single('file'), async (req, res) => {
  const mode = req.body.mode === 'DOCUMENT' ? 'DOCUMENT' : 'VEHICLE_PLATE';
  const documentCategory = String(req.body.document_category || '').trim().toUpperCase();
  let rawText = req.body.hint_text || '';
  let imageOcrUsed = false;
  let ocrConfidence = null;

  if (req.file?.path) {
    const contentCheck = verifyUploadedFile(req.file);
    if (!contentCheck.valid) {
      require('node:fs').unlinkSync(req.file.path);
      return res.status(400).json({ error: contentCheck.reason });
    }
    let worker = null;
    try {
      const preprocessedPath = path.join(path.dirname(req.file.path), `ocr-${path.basename(req.file.path)}.png`);
      await sharp(req.file.path)
        .rotate()
        .resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: false })
        .greyscale()
        .normalize()
        .sharpen()
        .threshold(180)
        .png()
        .toFile(preprocessedPath);

      worker = await createWorker('eng');
      await worker.setParameters({
        tessedit_pageseg_mode: '6',
        preserve_interword_spaces: '1',
      });
      const recognition = await worker.recognize(preprocessedPath);
      rawText = `${rawText}\n${recognition.data?.text || ''}`.trim();
      imageOcrUsed = Boolean(recognition.data?.text?.trim());
      ocrConfidence = Number.isFinite(recognition.data?.confidence) ? Math.round(recognition.data.confidence) : null;
    } catch (err) {
      console.error('[OCR] Tesseract image recognition failed:', err.message);
    } finally {
      if (worker) await worker.terminate();
      const preprocessedPath = path.join(path.dirname(req.file.path), `ocr-${path.basename(req.file.path)}.png`);
      if (fs.existsSync(preprocessedPath)) fs.unlinkSync(preprocessedPath);
    }
  }

  if (req.file?.path && !imageOcrUsed) {
    if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    return res.status(422).json({ error: 'OCR could not read any text from this image. Upload a clearer, well-lit photo and try again.' });
  }

  const result = runOcrExtraction({
    mode,
    rawText,
    originalFilename: req.file?.originalname || req.body.filename || '',
    documentCategory,
  });
  result.low_confidence = ocrConfidence !== null && ocrConfidence < 45;

  if (req.file?.path && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);

  res.json({
    ...result,
    engine: imageOcrUsed ? 'TESSERACT_LOCAL_IMAGE_OCR' : result.engine,
    image_ocr_used: imageOcrUsed,
    ocr_confidence: ocrConfidence,
  });
});

router.post('/categorize-observation', (req, res) => {
  const text = req.body?.text || '';
  res.json(categorizeObservation(text));
});

router.get('/inconsistencies/:inspectionId', (req, res) => {
  const id = safeInt(req.params.inspectionId);
  if (!id) return res.status(400).json({ error: 'Invalid inspection ID.' });
  res.json({
    inspection_id: id,
    disclaimer: AI_DISCLAIMER,
    flags: detectInconsistencies(id),
  });
});

router.get('/unusual-patterns', (_req, res) => {
  res.json(detectUnusualPatterns());
});

router.get('/checkpost-comparison', (_req, res) => {
  res.json(compareCheckPostPerformance());
});

module.exports = router;
