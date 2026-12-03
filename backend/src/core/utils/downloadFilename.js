const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function sanitizeSegment(value) {
  if (value === undefined || value === null) return '';
  return String(value)
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F\s]+/g, '_')
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[_-]+|[_-]+$/g, '');
}

function isoDate(input) {
  if (!input) return new Date().toISOString().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(input).trim())) return String(input).trim();
  const d = new Date(input);
  if (Number.isNaN(d.getTime())) return new Date().toISOString().slice(0, 10);
  return d.toISOString().slice(0, 10);
}

function formatMonthYear(month, year) {
  const m = Number(month);
  const y = Number(year);
  if (m >= 1 && m <= 12 && y >= 1900) {
    return `${MONTH_NAMES[m - 1]}_${y}`;
  }
  return '';
}

function formatPeriodSegment(opts = {}) {
  const { period, month, year, startDate, endDate, asOfDate } = opts;

  if (period) {
    const pStr = String(period).trim();
    const ymMatch = pStr.match(/^(\d{4})-(\d{2})$/);
    if (ymMatch) {
      return formatMonthYear(Number(ymMatch[2]), Number(ymMatch[1]));
    }
    return sanitizeSegment(pStr);
  }

  if (month && year) {
    return formatMonthYear(month, year);
  }

  if (startDate && endDate) {
    return `${isoDate(startDate)}_to_${isoDate(endDate)}`;
  }

  if (startDate) return isoDate(startDate);
  if (endDate) return isoDate(endDate);
  if (asOfDate) return isoDate(asOfDate);
  if (year && Number(year) >= 1900) return String(Number(year));

  return isoDate();
}

/**
 * Build a cross-platform, descriptive download filename:
 * Main_Report_Title[_Optional_Document_Number][_Optional_Filter][_Period_or_YYYY-MM-DD].ext
 */
function buildDownloadFilename({
  title,
  documentNumber,
  filter,
  period,
  month,
  year,
  startDate,
  endDate,
  asOfDate,
  includeDate = true,
  extension = 'pdf',
} = {}) {
  const cleanTitle = sanitizeSegment(title) || 'BFA_Report';
  const cleanDocNum = sanitizeSegment(documentNumber);
  const cleanFilter = sanitizeSegment(filter);
  const hasExplicitPeriod = Boolean(period || (month && year) || startDate || endDate || asOfDate || year);
  const periodSeg = (includeDate || hasExplicitPeriod)
    ? formatPeriodSegment({ period, month, year, startDate, endDate, asOfDate })
    : '';

  const parts = [cleanTitle];
  if (cleanDocNum && !cleanTitle.toLowerCase().includes(cleanDocNum.toLowerCase())) {
    parts.push(cleanDocNum);
  }
  if (cleanFilter) {
    parts.push(cleanFilter);
  }
  if (periodSeg) {
    parts.push(periodSeg);
  }

  const ext = String(extension || 'pdf').replace(/^\.+/, '').toLowerCase() || 'pdf';
  return `${parts.join('_')}.${ext}`;
}

function buildContentDisposition(filename, inline = false) {
  const safe = String(filename || 'BFA_Report.pdf')
    .replace(/["\\\r\n]/g, '_')
    .trim();
  const mode = inline ? 'inline' : 'attachment';
  return `${mode}; filename="${safe}"; filename*=UTF-8''${encodeURIComponent(safe)}`;
}

module.exports = {
  sanitizeSegment,
  formatPeriodSegment,
  buildDownloadFilename,
  buildContentDisposition,
};
