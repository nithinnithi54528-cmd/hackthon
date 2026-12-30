function validateBody(schema) {
  return (req, res, next) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join('.') || 'field'}: ${i.message}`);
      return res.status(400).json({
        error: 'Validation failed',
        details: issues,
      });
    }
    req.validated = parsed.data;
    return next();
  };
}

function safeInt(value, fallback = null) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

function csvCell(value) {
  if (value === null || value === undefined) return '';
  let str = String(value);
  // Protect against CSV formula injection in Excel/Sheets
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

module.exports = { validateBody, safeInt, csvCell };
