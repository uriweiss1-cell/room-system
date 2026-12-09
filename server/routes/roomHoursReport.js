const express = require('express');
const https = require('https');
const {
  Document, Paragraph, TextRun, Table, TableRow, TableCell,
  AlignmentType, WidthType, Packer, HeadingLevel, BorderStyle,
} = require('docx');
const { db } = require('../database');
const { authenticate, requirePerm } = require('../middleware/auth');

const router = express.Router();
router.use(authenticate);

const toMin = t => { if (!t) return 0; const [h, m] = (t || '').split(':').map(Number); return h * 60 + m; };
const norm = s => (s || '').trim().replace(/\s+/g, ' ').toLowerCase();

function fetchPlannedHours() {
  return new Promise((resolve, reject) => {
    const base = process.env.PSYCH_SYSTEM_URL || 'https://psychology-system.onrender.com';
    const url = `${base}/api/public/room-hours-planned`;
    const req = https.get(url, { timeout: 15000 }, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => { try { resolve(JSON.parse(data)); } catch (e) { reject(e); } });
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
    req.on('error', reject);
  });
}

function cell(text, bold = false, bg = undefined) {
  return new TableCell({
    shading: bg ? { fill: bg } : undefined,
    children: [new Paragraph({
      bidirectional: true,
      alignment: AlignmentType.CENTER,
      children: [new TextRun({ text: String(text), bold, rightToLeft: true })],
    })],
  });
}

function headerRow(labels) {
  return new TableRow({
    tableHeader: true,
    children: labels.map(l => cell(l, true, 'D9E1F2')),
  });
}

function dataRow(cols, gapColor) {
  return new TableRow({
    children: cols.map((c, i) => {
      let bg;
      if (i === 3 && gapColor) bg = gapColor;
      return cell(c, false, bg);
    }),
  });
}

router.get('/room-hours-report', requirePerm('assignments'), async (req, res) => {
  // 1. Actual weekly room hours per employee from room_assignments
  const assignments = db.get('room_assignments').filter({ assignment_type: 'permanent' }).value();
  const users = db.get('users').filter(u => u.is_active !== false).value();

  const actualByUserId = {};
  assignments.forEach(a => {
    if (!a.user_id) return;
    const h = (toMin(a.end_time) - toMin(a.start_time)) / 60;
    actualByUserId[a.user_id] = (actualByUserId[a.user_id] || 0) + h;
  });

  // Build lookup by normalized name
  const actualByNorm = {};
  users.forEach(u => {
    const key = norm(u.name);
    if (!actualByNorm[key]) actualByNorm[key] = { name: u.name, actualHours: 0 };
    actualByNorm[key].actualHours += actualByUserId[u.id] || 0;
  });
  Object.values(actualByNorm).forEach(r => { r.actualHours = Math.round(r.actualHours * 100) / 100; });

  // 2. Fetch planned from psychology-system
  let plannedList = [];
  let fetchNote = null;
  try {
    plannedList = await fetchPlannedHours();
  } catch (e) {
    fetchNote = `לא ניתן היה להתחבר למערכת הפסיכולוגים (${e.message}). הדוח מציג שעות בפועל בלבד.`;
  }

  // 3. Match
  const matched = [];
  const unmatchedPlanned = [];
  const usedNorms = new Set();

  plannedList.forEach(p => {
    const key = norm(p.name);
    if (actualByNorm[key]) {
      const actual = Math.round(actualByNorm[key].actualHours * 100) / 100;
      const planned = p.plannedRoomHours;
      const gap = Math.round((actual - planned) * 100) / 100;
      matched.push({ name: p.name, planned, actual, gap });
      usedNorms.add(key);
    } else {
      unmatchedPlanned.push({ name: p.name, planned: p.plannedRoomHours });
    }
  });

  matched.sort((a, b) => a.name.localeCompare(b.name, 'he'));

  // employees in room-system with no match in psychology-system
  const unmatchedActual = Object.values(actualByNorm)
    .filter(r => !usedNorms.has(norm(r.name)) && r.actualHours > 0)
    .sort((a, b) => a.name.localeCompare(b.name, 'he'));

  // 4. Build Word doc
  const today = new Date().toLocaleDateString('he-IL', { year: 'numeric', month: 'long', day: 'numeric' });

  const colWidths = [2200, 1600, 1600, 1600];
  const totalWidth = colWidths.reduce((a, b) => a + b, 0);

  const tableProps = {
    width: { size: totalWidth, type: WidthType.DXA },
    columnWidths: colWidths,
  };

  const sections = [];

  // Title
  sections.push(new Paragraph({
    text: 'השוואת שעות חדר — מתוכנן מול בפועל',
    heading: HeadingLevel.HEADING_1,
    alignment: AlignmentType.RIGHT,
    bidirectional: true,
  }));
  sections.push(new Paragraph({
    children: [new TextRun({ text: `עודכן: ${today}`, color: '888888', size: 20, rightToLeft: true })],
    alignment: AlignmentType.RIGHT,
    bidirectional: true,
  }));
  if (fetchNote) {
    sections.push(new Paragraph({
      children: [new TextRun({ text: `⚠️ ${fetchNote}`, color: 'C00000', size: 20, rightToLeft: true })],
      alignment: AlignmentType.RIGHT,
      bidirectional: true,
    }));
  }
  sections.push(new Paragraph({ text: '' }));

  // Main comparison table
  if (matched.length > 0) {
    sections.push(new Paragraph({
      children: [new TextRun({ text: 'השוואה (עובדים שמופיעים בשתי המערכות)', bold: true, rightToLeft: true })],
      alignment: AlignmentType.RIGHT,
      bidirectional: true,
    }));
    sections.push(new Table({
      ...tableProps,
      rows: [
        headerRow(['שם', 'מתוכנן (ש׳/שבוע)', 'בפועל (ש׳/שבוע)', 'פער']),
        ...matched.map(r => {
          const gapStr = r.gap > 0 ? `+${r.gap}` : String(r.gap);
          const gapBg = r.gap > 0 ? 'E2EFDA' : r.gap < 0 ? 'FCE4D6' : undefined;
          return dataRow([r.name, r.planned, r.actual, gapStr], gapBg);
        }),
      ],
    }));
    sections.push(new Paragraph({ text: '' }));
  }

  // Unmatched actual (in room-system, not in psychology-system)
  if (unmatchedActual.length > 0) {
    sections.push(new Paragraph({
      children: [new TextRun({ text: 'עובדים ב מערכת חדרים ללא מקבילה במערכת פסיכולוגים', bold: true, rightToLeft: true })],
      alignment: AlignmentType.RIGHT,
      bidirectional: true,
    }));
    sections.push(new Table({
      ...tableProps,
      rows: [
        headerRow(['שם', 'מתוכנן (ש׳/שבוע)', 'בפועל (ש׳/שבוע)', 'פער']),
        ...unmatchedActual.map(r => dataRow([r.name, '—', r.actualHours, '—'], undefined)),
      ],
    }));
    sections.push(new Paragraph({ text: '' }));
  }

  // Unmatched planned (in psychology-system, no room assignment)
  if (unmatchedPlanned.length > 0) {
    sections.push(new Paragraph({
      children: [new TextRun({ text: 'עובדים במערכת פסיכולוגים ללא שיבוץ חדר', bold: true, rightToLeft: true })],
      alignment: AlignmentType.RIGHT,
      bidirectional: true,
    }));
    sections.push(new Table({
      ...tableProps,
      rows: [
        headerRow(['שם', 'מתוכנן (ש׳/שבוע)', 'בפועל (ש׳/שבוע)', 'פער']),
        ...unmatchedPlanned.map(r => dataRow([r.name, r.planned, '—', '—'], undefined)),
      ],
    }));
  }

  const doc = new Document({
    sections: [{
      properties: { bidi: true },
      children: sections,
    }],
  });

  const buffer = await Packer.toBuffer(doc);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  res.setHeader('Content-Disposition', `attachment; filename="room-hours-${new Date().toISOString().slice(0,10)}.docx"`);
  res.send(buffer);
});

module.exports = router;
