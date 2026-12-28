import PDFDocument from 'pdfkit';
import { eq, desc } from 'drizzle-orm';
import { db, schema } from '../../db/client.js';
import { AppError } from '../../lib/errors.js';
import type { StudentDetailedQuestion } from '@elite/shared';
import { getStudentAnalysis } from '../results/index.js';
import { computePostExamAnalytics } from '../results/analytics.js';
import {
  uploadObject,
  getObject,
  deleteObject,
  listObjects,
  isStorageAvailable
} from '../../lib/storage.js';

const PAGE_LEFT = 40;
const PAGE_WIDTH = 515; // A4 (595.28pt) minus 40pt margins
const PAGE_BOTTOM = 784; // content must stop above footer
const FOOTER_Y = 804;

// Brand palette (soft rose-red & neutral slate)
const BRAND = '#b44c4c';
const BRAND_DARK = '#943a3a';
const BRAND_BG = '#fdf2f2';
const BRAND_BORDER = '#f3d1d1';
const TEXT = '#2a2424';
const MUTED = '#6b6262';
const LIGHT_BORDER = '#e8dfdf';
const GREEN = '#047857';
const GREEN_BG = '#ecfdf5';
const GREEN_BORDER = '#a7f3d0';
const AMBER = '#b45309';
const AMBER_BG = '#fffbeb';
const AMBER_BORDER = '#fde68a';
const SLATE_BG = '#f5f3f3';
const ZEBRA = '#fcfafa';

/**
 * pdfkit's built-in Helvetica only supports WinAnsi characters, so anything else
 * (e.g. "→", "—", smart quotes) renders as garbage. Map common ones to safe ASCII
 * equivalents and drop anything still unsupported.
 */
function clean(input: unknown): string {
  return String(input ?? '')
    .replace(/→|⇒|➜|➔/g, '>')
    .replace(/←/g, '<')
    .replace(/[—–]/g, '-')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/…/g, '...')
    .replace(/[\u00A0\u2000-\u200B]/g, ' ')
    .replace(/```[a-zA-Z]*\n?/g, '')
    .replace(/`/g, '')
    .replace(/\r/g, '')
    .replace(/[^\n\t\x20-\x7E\xA1-\xFF\u2022]/g, '')
    .trim();
}

function difficultyRank(subtopic: string | null | undefined): number {
  const s = String(subtopic || '').toLowerCase();
  if (s === 'easy') return 0;
  if (s === 'medium') return 1;
  if (s === 'hard') return 2;
  return 9;
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function formatDuration(startIso: string | null | undefined, endIso: string | null | undefined): string {
  if (!startIso || !endIso) return '-';
  const ms = new Date(endIso).getTime() - new Date(startIso).getTime();
  if (!Number.isFinite(ms) || ms <= 0) return '-';
  const totalSec = Math.round(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    return `${hrs}h ${mins % 60}m`;
  }
  return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
}

function formatMarks(n: number | null | undefined): string {
  const val = Number(n ?? 0);
  if (!Number.isFinite(val)) return '0';
  return Number.isInteger(val) ? String(val) : val.toFixed(2).replace(/\.?0+$/, '');
}

function drawRoundedRect(
  doc: PDFKit.PDFDocument,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fill?: string,
  stroke?: string,
  lineWidth = 0.75
) {
  doc.save();
  doc.lineWidth(lineWidth);
  doc.roundedRect(x, y, w, h, r);
  if (fill && stroke) {
    doc.fillAndStroke(fill, stroke);
  } else if (fill) {
    doc.fill(fill);
  } else if (stroke) {
    doc.stroke(stroke);
  }
  doc.restore();
}

function drawProgressBar(
  doc: PDFKit.PDFDocument,
  x: number,
  y: number,
  w: number,
  h: number,
  pct: number,
  fillColor: string,
  trackColor = '#efe8e8'
) {
  const clamped = Math.max(0, Math.min(100, pct));
  drawRoundedRect(doc, x, y, w, h, h / 2, trackColor);
  if (clamped > 0) {
    const fw = Math.max(h, (w * clamped) / 100);
    drawRoundedRect(doc, x, y, Math.min(w, fw), h, h / 2, fillColor);
  }
}

function addFooters(doc: PDFKit.PDFDocument, leftLabel: string) {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const prevBottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.save().strokeColor(LIGHT_BORDER).lineWidth(0.5)
      .moveTo(PAGE_LEFT, FOOTER_Y - 7).lineTo(PAGE_LEFT + PAGE_WIDTH, FOOTER_Y - 7).stroke().restore();
    doc.font('Helvetica').fontSize(7.5).fillColor(MUTED).text(
      leftLabel,
      PAGE_LEFT, FOOTER_Y, { width: 380, lineBreak: false }
    );
    doc.font('Helvetica-Bold').fontSize(7.5).fillColor(MUTED).text(
      `Page ${i + 1} of ${range.count}`,
      PAGE_LEFT + 380, FOOTER_Y, { width: PAGE_WIDTH - 380, align: 'right', lineBreak: false }
    );
    doc.page.margins.bottom = prevBottom;
  }
}

/**
 * Invalidate cached PDF report(s) for a specific student after review/recompute.
 */
export async function invalidateStudentReportCache(examId: string, studentId: string): Promise<void> {
  if (!isStorageAvailable) return;
  try {
    await deleteObject(`reports/${examId}/${studentId}.pdf`);
    const versioned = await listObjects(`reports/${examId}/${studentId}_`);
    await Promise.allSettled(versioned.map(key => deleteObject(key)));
  } catch {
    // Non-fatal: versioned keys already prevent serving stale data
  }
}

/**
 * Invalidate all cached student PDF reports for an exam (e.g. after scoring update or recompute).
 */
export async function invalidateExamReportCaches(examId: string): Promise<void> {
  if (!isStorageAvailable) return;
  try {
    const keys = await listObjects(`reports/${examId}/`);
    await Promise.allSettled(keys.map(key => deleteObject(key)));
  } catch {
    // Non-fatal
  }
}

export interface GeneratePdfOptions {
  force?: boolean;
  allowPending?: boolean;
}

export async function generateStudentReportPdf(
  examId: string,
  studentId: string,
  options: GeneratePdfOptions = {}
): Promise<Buffer> {
  const analysis = await getStudentAnalysis(examId, studentId);
  const isPending = analysis.resultStatus === 'pending_review';

  if (isPending && !options.allowPending) {
    throw new AppError(
      409,
      'REPORT_PENDING_REVIEW',
      `Full report cannot be finalized yet: ${analysis.pendingReviewCount || 1} speaking/explain response(s) are still pending teacher review.`
    );
  }

  const version = analysis.computedAt ? new Date(analysis.computedAt).getTime() : 0;
  const cacheKey = `reports/${examId}/${studentId}_${version}.pdf`;
  const canCache = isStorageAvailable && !isPending;

  if (canCache && !options.force) {
    try {
      const cached = await getObject(cacheKey);
      if (cached && cached.length > 4 && cached.subarray(0, 4).toString() === '%PDF') {
        return cached;
      }
    } catch {
      // Cache miss or transient storage error — regenerate cleanly
    }
  }

  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({ margin: 40, size: 'A4', bufferPages: true });
    const chunks: Buffer[] = [];

    doc.on('data', chunk => chunks.push(chunk));
    doc.on('end', () => {
      const buffer = Buffer.concat(chunks);
      if (canCache) {
        uploadObject(cacheKey, buffer, 'application/pdf').catch(() => {});
      }
      resolve(buffer);
    });
    doc.on('error', err => reject(err));

    const ensureSpace = (height: number) => {
      if (doc.y + height > PAGE_BOTTOM) {
        doc.addPage();
        doc.x = PAGE_LEFT;
        doc.y = 40;
        return true;
      }
      return false;
    };

    const heading = (text: string, rightNote?: string) => {
      ensureSpace(36);
      const y = doc.y;
      doc.save().rect(PAGE_LEFT, y + 1, 3.5, 13).fill(BRAND).restore();
      doc.font('Helvetica-Bold').fontSize(11.5).fillColor(TEXT)
        .text(text, PAGE_LEFT + 10, y, { width: rightNote ? 340 : PAGE_WIDTH - 10, lineBreak: false });
      if (rightNote) {
        doc.font('Helvetica').fontSize(8.2).fillColor(MUTED)
          .text(rightNote, PAGE_LEFT + 350, y + 2, { width: PAGE_WIDTH - 350, align: 'right', lineBreak: false });
      }
      doc.x = PAGE_LEFT;
      doc.y = y + 20;
    };

    // ---------- Top Brand Banner ----------
    doc.save().rect(0, 0, 595.28, 76).fill(BRAND).restore();
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#f9e1e1')
      .text('ELITE MOCK TEST  \u2022  COMPLETE STUDENT PERFORMANCE REPORT', PAGE_LEFT, 18, { width: 390, lineBreak: false });

    const badgeBg = isPending ? AMBER_BG : '#ecfdf5';
    const badgeColor = isPending ? AMBER : GREEN;
    const badgeText = isPending ? 'PREVIEW - PENDING REVIEW' : 'FINALIZED REPORT';
    drawRoundedRect(doc, PAGE_LEFT + PAGE_WIDTH - 128, 15, 128, 16, 4, badgeBg);
    doc.font('Helvetica-Bold').fontSize(6.8).fillColor(badgeColor)
      .text(badgeText, PAGE_LEFT + PAGE_WIDTH - 128, 19.5, { width: 128, align: 'center', lineBreak: false });

    doc.font('Helvetica-Bold').fontSize(16.5).fillColor('#ffffff')
      .text(clean(analysis.examTitle), PAGE_LEFT, 36, { width: PAGE_WIDTH, ellipsis: true, lineBreak: false });

    doc.x = PAGE_LEFT;
    doc.y = 90;

    // Pending warning strip if previewing before full review
    if (isPending) {
      drawRoundedRect(doc, PAGE_LEFT, doc.y, PAGE_WIDTH, 26, 5, AMBER_BG, AMBER_BORDER, 0.75);
      doc.font('Helvetica-Bold').fontSize(8).fillColor(AMBER)
        .text(
          `Note: ${analysis.pendingReviewCount || 1} speaking/explain response(s) are still awaiting teacher review. Scores may change once finalized.`,
          PAGE_LEFT + 12, doc.y + 8.5, { width: PAGE_WIDTH - 24, lineBreak: false }
        );
      doc.y += 35;
    }

    // ---------- Student Info & Timing Strip ----------
    const infoY = doc.y;
    drawRoundedRect(doc, PAGE_LEFT, infoY, PAGE_WIDTH, 70, 6, ZEBRA, BRAND_BORDER);

    // Row 1: Name | Roll No | Proctoring
    doc.font('Helvetica-Bold').fontSize(7.5).fillColor(MUTED)
      .text('STUDENT NAME', PAGE_LEFT + 14, infoY + 9, { width: 240, lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(11).fillColor(TEXT)
      .text(clean(analysis.studentName), PAGE_LEFT + 14, infoY + 20, { width: 260, ellipsis: true, lineBreak: false });

    doc.font('Helvetica-Bold').fontSize(7.5).fillColor(MUTED)
      .text('ROLL NUMBER', PAGE_LEFT + 290, infoY + 9, { width: 100, lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(11).fillColor(TEXT)
      .text(clean(analysis.rollNo), PAGE_LEFT + 290, infoY + 20, { width: 105, lineBreak: false });

    const tabSwitches = analysis.attemptMeta?.tabSwitches || 0;
    const totalViolations = (analysis.attemptMeta?.securityViolations || 0) + tabSwitches;
    doc.font('Helvetica-Bold').fontSize(7.5).fillColor(MUTED)
      .text('PROCTORING', PAGE_LEFT + 405, infoY + 9, { width: 96, align: 'right', lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor(totalViolations > 0 ? BRAND_DARK : GREEN)
      .text(
        totalViolations > 0 ? `${totalViolations} Alert${totalViolations === 1 ? '' : 's'}` : 'Clean',
        PAGE_LEFT + 405, infoY + 21, { width: 96, align: 'right', lineBreak: false }
      );

    // Divider
    doc.save().strokeColor(LIGHT_BORDER).lineWidth(0.5)
      .moveTo(PAGE_LEFT + 12, infoY + 38).lineTo(PAGE_LEFT + PAGE_WIDTH - 12, infoY + 38).stroke().restore();

    // Row 2: Started | Submitted | Duration | Safe Browser
    const metaItems = [
      { x: PAGE_LEFT + 14, w: 155, label: 'STARTED', value: formatDateTime(analysis.attemptMeta?.startedAt) },
      { x: PAGE_LEFT + 175, w: 155, label: 'SUBMITTED', value: formatDateTime(analysis.attemptMeta?.submittedAt) },
      { x: PAGE_LEFT + 338, w: 78, label: 'DURATION', value: formatDuration(analysis.attemptMeta?.startedAt, analysis.attemptMeta?.submittedAt) },
      { x: PAGE_LEFT + 422, w: 79, label: 'SCREEN LOCK', value: analysis.attemptMeta?.isSafeBrowser ? 'Enabled' : 'Off', align: 'right' as const },
    ];
    for (const m of metaItems) {
      doc.font('Helvetica-Bold').fontSize(6.5).fillColor(MUTED)
        .text(m.label, m.x, infoY + 44, { width: m.w, align: m.align, lineBreak: false });
      doc.font('Helvetica').fontSize(8).fillColor(TEXT)
        .text(clean(m.value), m.x, infoY + 54, { width: m.w, align: m.align, lineBreak: false });
    }

    doc.x = PAGE_LEFT;
    doc.y = infoY + 82;

    // ---------- Score Summary Card ----------
    const cardY = doc.y;
    const cardH = 62;
    drawRoundedRect(doc, PAGE_LEFT, cardY, PAGE_WIDTH, cardH, 6, '#ffffff', BRAND_BORDER, 1);

    const cardCols = analysis.assignmentMax > 0
      ? [
          { x: 54, w: 112, label: 'ASSIGNMENT', value: `${formatMarks(analysis.assignmentMarks)} / ${formatMarks(analysis.assignmentMax)}`, color: TEXT },
          { x: 178, w: 120, label: 'SCALED EXAM', value: `${analysis.examScaled.toFixed(2)} / ${formatMarks(analysis.examMax)}`, color: TEXT },
          { x: 310, w: 108, label: 'FINAL TOTAL', value: `${analysis.total.toFixed(2)} / 100`, color: BRAND_DARK },
          { x: 428, w: 115, label: 'STATUS / GRADE', value: analysis.passed ? analysis.gradeLabel : 'Not Passed', color: analysis.passed ? GREEN : BRAND_DARK, small: true },
        ]
      : [
          { x: 56, w: 155, label: 'NORMALISED SCORE', value: `${analysis.examScaled.toFixed(2)} / ${formatMarks(analysis.examMax)}`, color: TEXT },
          { x: 224, w: 140, label: 'FINAL PERCENTAGE', value: `${analysis.total.toFixed(2)}%`, color: BRAND_DARK },
          { x: 378, w: 162, label: 'STATUS / GRADE', value: analysis.passed ? analysis.gradeLabel : 'Not Passed', color: analysis.passed ? GREEN : BRAND_DARK, small: true },
        ];

    for (let i = 1; i < cardCols.length; i++) {
      const divX = cardCols[i].x - 10;
      doc.save().strokeColor(LIGHT_BORDER).lineWidth(0.75)
        .moveTo(divX, cardY + 12).lineTo(divX, cardY + cardH - 12).stroke().restore();
    }

    for (const c of cardCols) {
      doc.fillColor(MUTED).font('Helvetica-Bold').fontSize(7.5)
        .text(c.label, c.x, cardY + 14, { width: c.w, lineBreak: false });
      doc.fillColor(c.color).font('Helvetica-Bold').fontSize(c.small ? 12.5 : 15.5)
        .text(clean(c.value), c.x, cardY + (c.small ? 31 : 28), { width: c.w, lineBreak: false });
    }
    doc.x = PAGE_LEFT;
    doc.y = cardY + cardH + 15;

    // ---------- Question Attempt Summary ----------
    heading('Question Attempt Summary');

    const totalQuestions = analysis.totalQuestions ?? analysis.allQuestions?.length ??
      ((analysis.correctCount ?? 0) + (analysis.wrongCount ?? 0) + (analysis.unansweredCount ?? 0));
    const attemptedCount = analysis.attemptedCount ?? (
      analysis.allQuestions
        ? analysis.allQuestions.filter(q => q.studentAnswer !== null && q.studentAnswer !== '').length
        : ((analysis.correctCount ?? 0) + (analysis.wrongCount ?? 0))
    );
    const unattemptedCount = analysis.unansweredCount ?? Math.max(0, totalQuestions - attemptedCount);
    const correctCount = analysis.correctCount ?? (
      analysis.allQuestions ? analysis.allQuestions.filter(q => q.isCorrect).length : 0
    );
    const wrongCount = analysis.wrongCount ?? (
      analysis.allQuestions ? analysis.allQuestions.filter(q => q.studentAnswer && !q.isCorrect).length : 0
    );

    const attemptCardY = doc.y;
    const attemptCardH = 50;
    drawRoundedRect(doc, PAGE_LEFT, attemptCardY, PAGE_WIDTH, attemptCardH, 6, ZEBRA, LIGHT_BORDER);

    const attemptCols = [
      { x: 52,  w: 88, label: 'TOTAL',       value: `${totalQuestions}`,   color: TEXT },
      { x: 154, w: 88, label: 'ATTEMPTED',   value: `${attemptedCount}`,   color: TEXT },
      { x: 256, w: 94, label: 'UNATTEMPTED', value: `${unattemptedCount}`, color: AMBER },
      { x: 364, w: 80, label: 'CORRECT',     value: `${correctCount}`,     color: GREEN },
      { x: 458, w: 84, label: 'INCORRECT',   value: `${wrongCount}`,       color: BRAND_DARK },
    ];

    for (let i = 1; i < attemptCols.length; i++) {
      const divX = attemptCols[i].x - 10;
      doc.save().strokeColor(LIGHT_BORDER).lineWidth(0.75)
        .moveTo(divX, attemptCardY + 10).lineTo(divX, attemptCardY + attemptCardH - 10).stroke().restore();
    }

    for (const c of attemptCols) {
      doc.fillColor(MUTED).font('Helvetica-Bold').fontSize(7)
        .text(c.label, c.x, attemptCardY + 11, { width: c.w, lineBreak: false });
      doc.fillColor(c.color).font('Helvetica-Bold').fontSize(15)
        .text(c.value, c.x, attemptCardY + 24, { width: c.w, lineBreak: false });
    }
    doc.x = PAGE_LEFT;
    doc.y = attemptCardY + attemptCardH + 16;

    // ---------- Topic Breakdown Table with Accuracy Bars ----------
    const sortedTopics = [...analysis.topicScores].sort((a, b) => {
      const t = String(a.topic).localeCompare(String(b.topic));
      if (t !== 0) return t;
      return difficultyRank(a.subtopic) - difficultyRank(b.subtopic);
    });

    heading('Topic Breakdown', `${sortedTopics.length} areas`);

    const cols = [
      { key: 'topic', title: 'TOPIC', x: 48, w: 158 },
      { key: 'subtopic', title: 'LEVEL', x: 210, w: 66 },
      { key: 'score', title: 'SCORE', x: 280, w: 52 },
      { key: 'bar', title: 'ACCURACY', x: 336, w: 132 },
      { key: 'level', title: 'STATUS', x: 472, w: 74 },
    ] as const;

    const drawTableHeader = () => {
      const top = doc.y;
      drawRoundedRect(doc, PAGE_LEFT, top, PAGE_WIDTH, 22, 4, BRAND_BG, BRAND_BORDER);
      doc.font('Helvetica-Bold').fontSize(7.5).fillColor(BRAND_DARK);
      for (const c of cols) {
        doc.text(c.title, c.x, top + 7.5, { width: c.w, lineBreak: false });
      }
      doc.x = PAGE_LEFT;
      doc.y = top + 24;
    };
    drawTableHeader();

    sortedTopics.forEach((t, rowIdx) => {
      const topicLabel = t.fewQuestions ? `${clean(t.topic)} (few Qs)` : clean(t.topic);
      const subtopicLabel = clean(t.subtopic) || '-';
      const scoreLabel = `${t.correct} / ${t.total}`;
      const statusLabel = clean(t.level).toUpperCase();

      doc.font('Helvetica-Bold').fontSize(8.2);
      const topicH = doc.heightOfString(topicLabel, { width: cols[0].w });
      const rowH = Math.max(22, topicH + 10);

      if (doc.y + rowH > PAGE_BOTTOM) {
        doc.addPage();
        doc.x = PAGE_LEFT;
        doc.y = 40;
        drawTableHeader();
      }

      const y = doc.y;
      if (rowIdx % 2 === 1) {
        doc.save().rect(PAGE_LEFT, y, PAGE_WIDTH, rowH).fill(ZEBRA).restore();
      }

      const barColor = t.level === 'strong' ? GREEN : t.level === 'average' ? AMBER : BRAND;

      doc.font('Helvetica-Bold').fontSize(8.2).fillColor(TEXT)
        .text(topicLabel, cols[0].x, y + 5, { width: cols[0].w });
      doc.font('Helvetica').fontSize(8).fillColor(MUTED)
        .text(subtopicLabel, cols[1].x, y + 5.5, { width: cols[1].w });
      doc.font('Helvetica').fontSize(8.2).fillColor(TEXT)
        .text(scoreLabel, cols[2].x, y + 5.5, { width: cols[2].w });

      // Inline progress bar + numeric %
      drawProgressBar(doc, cols[3].x, y + 8, 86, 6, t.pct, barColor);
      doc.font('Helvetica-Bold').fontSize(8).fillColor(TEXT)
        .text(`${t.pct.toFixed(0)}%`, cols[3].x + 92, y + 5.5, { width: 36, lineBreak: false });

      doc.font('Helvetica-Bold').fontSize(7.8).fillColor(barColor)
        .text(statusLabel, cols[4].x, y + 5.5, { width: cols[4].w });

      doc.save().strokeColor(LIGHT_BORDER).lineWidth(0.5)
        .moveTo(PAGE_LEFT, y + rowH).lineTo(PAGE_LEFT + PAGE_WIDTH, y + rowH).stroke().restore();
      doc.x = PAGE_LEFT;
      doc.y = y + rowH;
    });
    doc.moveDown(1.1);

    // ---------- Strong / Mastered Topics ----------
    if (analysis.goodAtTopics.length > 0) {
      heading('Strong Topics (Mastered)', `${analysis.goodAtTopics.length} areas`);
      const chipsPerRow = 2;
      const gap = 8;
      const chipW = (PAGE_WIDTH - gap) / chipsPerRow;
      for (let i = 0; i < analysis.goodAtTopics.length; i += chipsPerRow) {
        const pair = analysis.goodAtTopics.slice(i, i + chipsPerRow);
        ensureSpace(38);
        const rowY = doc.y;
        pair.forEach((g, idx) => {
          const cx = PAGE_LEFT + idx * (chipW + gap);
          drawRoundedRect(doc, cx, rowY, chipW, 32, 5, GREEN_BG, GREEN_BORDER, 0.75);
          doc.font('Helvetica-Bold').fontSize(8.5).fillColor(GREEN)
            .text(clean(g.topic) + (g.subtopic ? ` (${clean(g.subtopic)})` : ''), cx + 10, rowY + 6, { width: chipW - 60, ellipsis: true, lineBreak: false });
          doc.font('Helvetica').fontSize(7.5).fillColor(MUTED)
            .text(`${g.correct} of ${g.total} correct`, cx + 10, rowY + 19, { width: chipW - 60, lineBreak: false });
          doc.font('Helvetica-Bold').fontSize(11).fillColor(GREEN)
            .text(`${g.pct.toFixed(0)}%`, cx + chipW - 48, rowY + 10, { width: 38, align: 'right', lineBreak: false });
        });
        doc.x = PAGE_LEFT;
        doc.y = rowY + 38;
      }
      doc.moveDown(0.5);
    }

    // ---------- Key Focus Areas for Revision ----------
    if (analysis.focusAreas.length > 0) {
      heading('Key Focus Areas for Revision', `${analysis.focusAreas.length} areas`);
      for (const f of analysis.focusAreas.slice(0, 8)) {
        const text = `${clean(f.topic)}${f.subtopic ? ` (${clean(f.subtopic)})` : ''} - ${f.pct.toFixed(0)}% accuracy: ${clean(f.recommendation)}`;
        doc.font('Helvetica').fontSize(8.3);
        const h = doc.heightOfString(text, { width: PAGE_WIDTH - 24 }) + 10;
        ensureSpace(h + 4);
        const y = doc.y;
        const isWeak = f.level === 'weak';
        drawRoundedRect(doc, PAGE_LEFT, y, PAGE_WIDTH, h, 4, isWeak ? BRAND_BG : AMBER_BG, isWeak ? BRAND_BORDER : AMBER_BORDER, 0.6);
        doc.fillColor(TEXT).text(text, PAGE_LEFT + 12, y + 5, { width: PAGE_WIDTH - 24 });
        doc.y = y + h + 5;
      }
      doc.x = PAGE_LEFT;
      doc.moveDown(0.8);
    }

    // ---------- Full Question-by-Question Review (ALL questions) ----------
    const allItems: StudentDetailedQuestion[] = (analysis.allQuestions && analysis.allQuestions.length > 0)
      ? analysis.allQuestions
      : analysis.wrongQuestions.map((w, i): StudentDetailedQuestion => ({
          ...w,
          index: i + 1,
          type: 'mcq',
          subtopic: w.subtopic,
          options: [] as { key: string; text: string }[],
          isCorrect: false,
          marksAwarded: 0,
          maxMarks: 1
        }));

    if (allItems.length > 0) {
      heading(
        'Complete Question-by-Question Review',
        `${allItems.length} questions (${correctCount} correct, ${wrongCount} incorrect, ${unattemptedCount} unattempted)`
      );

      for (let i = 0; i < allItems.length; i++) {
        const item = allItems[i];
        const qType = item.type || 'mcq';
        const isUnanswered = item.studentAnswer === null || item.studentAnswer === '' ||
          (qType === 'speak' && !item.studentAnswer);
        const isQPending = (qType === 'speak' || qType === 'choose_explain') &&
          item.speakingStatus != null && item.speakingStatus !== 'final' && !isUnanswered &&
          (qType === 'speak' || !item.isCorrect);

        const formatOpt = (key: string | null | undefined) => {
          if (!key) return '';
          const match = (item.options || []).find(o => String(o.key).toLowerCase() === String(key).toLowerCase());
          return match ? `${String(key).toUpperCase()}) ${clean(match.text)}` : `Option ${String(key).toUpperCase()}`;
        };

        let yourAnswerText = '';
        let expectedAnswerText = '';

        if (qType === 'speak') {
          yourAnswerText = isUnanswered
            ? 'Not answered'
            : clean(item.speakingTranscript || item.studentAnswer);
          expectedAnswerText = clean(item.correctAnswer || 'Teacher rubric / key points');
        } else if (qType === 'typing') {
          if (isUnanswered) {
            yourAnswerText = 'Not answered';
          } else {
            const metrics = [
              item.typingWpm != null ? `${Number(item.typingWpm).toFixed(1)} WPM` : null,
              item.typingAccuracyPct != null ? `${Number(item.typingAccuracyPct).toFixed(1)}% accuracy` : null,
              item.typingBackspaceCount != null ? `${item.typingBackspaceCount} backspaces` : null
            ].filter(Boolean).join(', ');
            yourAnswerText = `${clean(item.studentAnswer)}${metrics ? ` [${metrics}]` : ''}`;
          }
          expectedAnswerText = clean(item.correctAnswer || 'Exact passage match');
        } else if (qType === 'choose_explain') {
          const optPart = isUnanswered ? 'Not answered' : formatOpt(item.studentAnswer);
          yourAnswerText = item.speakingTranscript
            ? `${optPart}  |  Spoken explanation: "${clean(item.speakingTranscript)}"`
            : optPart;
          expectedAnswerText = item.correctAnswer && item.correctAnswer.length <= 2
            ? formatOpt(item.correctAnswer)
            : clean(item.correctAnswer || 'Correct option / rubric');
        } else {
          yourAnswerText = isUnanswered ? 'Not answered' : formatOpt(item.studentAnswer);
          expectedAnswerText = formatOpt(item.correctAnswer);
        }

        const qNumLabel = item.index || i + 1;
        const typeLabel = qType === 'choose_explain' ? 'EXPLAIN' : qType.toUpperCase();
        const metaText = `${typeLabel}  \u2022  ${clean(item.topic)}${item.subtopic ? ` / ${clean(item.subtopic)}` : ''}`;
        const bodyText = clean(item.bodyMd);
        const codeText = item.codeSnippet ? clean(item.codeSnippet) : '';
        const teacherNoteText = item.speakingNote ? clean(item.speakingNote) : '';
        const explText = item.explanationMd ? clean(item.explanationMd) : '';
        const marksText = `${formatMarks(item.marksAwarded)} / ${formatMarks(item.maxMarks ?? 1)} mk`;

        const statusLabel = isUnanswered
          ? 'UNANSWERED'
          : isQPending
          ? 'PENDING'
          : item.isCorrect
          ? 'CORRECT'
          : 'INCORRECT';
        const statusColor = isUnanswered
          ? AMBER
          : isQPending
          ? AMBER
          : item.isCorrect
          ? GREEN
          : BRAND_DARK;
        const statusBg = isUnanswered || isQPending
          ? AMBER_BG
          : item.isCorrect
          ? GREEN_BG
          : BRAND_BG;

        // Measure card height so cards never split awkwardly across pages
        const innerW = PAGE_WIDTH - 24;
        doc.font('Helvetica-Bold').fontSize(8.8);
        const bodyH = doc.heightOfString(bodyText, { width: innerW });
        doc.font('Courier').fontSize(7.4);
        const codeH = codeText ? doc.heightOfString(codeText, { width: innerW - 14 }) + 12 : 0;
        doc.font('Helvetica').fontSize(8);
        const yourH = doc.heightOfString(`What you answered: ${yourAnswerText}`, { width: innerW });
        doc.font('Helvetica-Bold').fontSize(8);
        const expH = doc.heightOfString(`Expected / Correct: ${expectedAnswerText}`, { width: innerW });
        doc.font('Helvetica').fontSize(7.7);
        const noteH = teacherNoteText ? doc.heightOfString(`Teacher Note: ${teacherNoteText}`, { width: innerW }) + 3 : 0;
        const explH = explText ? doc.heightOfString(`Explanation: ${explText}`, { width: innerW }) + 3 : 0;

        const cardTotalH = 23 + bodyH + (codeH ? codeH + 5 : 0) + 6 + yourH + 2 + expH + noteH + explH + 10;

        if (cardTotalH <= PAGE_BOTTOM - 50) {
          ensureSpace(cardTotalH + 6);
        } else {
          ensureSpace(120);
        }

        const y = doc.y;
        drawRoundedRect(doc, PAGE_LEFT, y, PAGE_WIDTH, cardTotalH, 5, '#ffffff', LIGHT_BORDER, 0.75);
        doc.save().rect(PAGE_LEFT, y + 4, 3, cardTotalH - 8).fill(statusColor).restore();

        // Top row: Q# + metadata + marks + status pill
        doc.font('Helvetica-Bold').fontSize(8.5).fillColor(TEXT)
          .text(`Q${qNumLabel}`, PAGE_LEFT + 12, y + 7, { width: 32, lineBreak: false });
        doc.font('Helvetica').fontSize(7.8).fillColor(MUTED)
          .text(metaText, PAGE_LEFT + 40, y + 7.5, { width: 300, ellipsis: true, lineBreak: false });
        doc.font('Helvetica-Bold').fontSize(7.5).fillColor(MUTED)
          .text(marksText, PAGE_LEFT + 345, y + 7.5, { width: 78, align: 'right', lineBreak: false });

        drawRoundedRect(doc, PAGE_LEFT + PAGE_WIDTH - 84, y + 5, 74, 14, 3, statusBg);
        doc.font('Helvetica-Bold').fontSize(6.6).fillColor(statusColor)
          .text(statusLabel, PAGE_LEFT + PAGE_WIDTH - 84, y + 8.5, { width: 74, align: 'center', lineBreak: false });

        let cy = y + 23;
        doc.font('Helvetica-Bold').fontSize(8.8).fillColor(TEXT)
          .text(bodyText, PAGE_LEFT + 12, cy, { width: innerW });
        cy += bodyH + 5;

        if (codeText) {
          drawRoundedRect(doc, PAGE_LEFT + 12, cy, innerW, codeH, 4, SLATE_BG, LIGHT_BORDER, 0.5);
          doc.font('Courier').fontSize(7.4).fillColor(TEXT)
            .text(codeText, PAGE_LEFT + 19, cy + 6, { width: innerW - 14 });
          cy += codeH + 5;
        }

        doc.font('Helvetica').fontSize(8).fillColor(item.isCorrect ? GREEN : isUnanswered || isQPending ? AMBER : BRAND_DARK)
          .text(`What you answered: ${yourAnswerText}`, PAGE_LEFT + 12, cy, { width: innerW });
        cy += yourH + 2;

        doc.font('Helvetica-Bold').fontSize(8).fillColor(GREEN)
          .text(`Expected / Correct: ${expectedAnswerText}`, PAGE_LEFT + 12, cy, { width: innerW });
        cy += expH;

        if (teacherNoteText) {
          cy += 3;
          doc.font('Helvetica').fontSize(7.7).fillColor(TEXT)
            .text(`Teacher Note: ${teacherNoteText}`, PAGE_LEFT + 12, cy, { width: innerW });
          cy += noteH - 3;
        }

        if (explText) {
          cy += 3;
          doc.font('Helvetica').fontSize(7.7).fillColor(MUTED)
            .text(`Explanation: ${explText}`, PAGE_LEFT + 12, cy, { width: innerW });
        }

        doc.x = PAGE_LEFT;
        doc.y = y + cardTotalH + 6;
      }
    }

    addFooters(doc, `Elite Mock Test  \u2022  Student Performance Report  \u2022  ${clean(analysis.rollNo)}`);
    doc.end();
  });
}

/**
 * Generates a class-wide / exam-level PDF summary report including KPIs, score
 * distribution chart, topic mastery bars, hardest questions, and student leaderboard.
 */
export async function generateClassReportPdf(examId: string): Promise<Buffer> {
  const [exam] = await db.select().from(schema.exams).where(eq(schema.exams.id, examId)).limit(1);
  if (!exam) throw new AppError(404, 'NOT_FOUND', 'Exam not found');

  const [analytics, resultRows] = await Promise.all([
    computePostExamAnalytics(examId),
    db.select({
      rollNo: schema.students.rollNo,
      name: schema.students.name,
      correctCount: schema.results.correctCount,
      wrongCount: schema.results.wrongCount,
      unansweredCount: schema.results.unansweredCount,
      total: schema.results.total,
      passed: schema.results.passed,
      gradeLabel: schema.results.gradeLabel,
      status: schema.results.status
    })
      .from(schema.results)
      .innerJoin(schema.students, eq(schema.results.studentId, schema.students.id))
      .where(eq(schema.results.examId, examId))
      .orderBy(desc(schema.results.total))
  ]);

  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({ margin: 40, size: 'A4', bufferPages: true });
    const chunks: Buffer[] = [];

    doc.on('data', chunk => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', err => reject(err));

    const ensureSpace = (height: number) => {
      if (doc.y + height > PAGE_BOTTOM) {
        doc.addPage();
        doc.x = PAGE_LEFT;
        doc.y = 40;
        return true;
      }
      return false;
    };

    const heading = (text: string, rightNote?: string) => {
      ensureSpace(34);
      const y = doc.y;
      doc.save().rect(PAGE_LEFT, y + 1, 3.5, 13).fill(BRAND).restore();
      doc.font('Helvetica-Bold').fontSize(11.5).fillColor(TEXT)
        .text(text, PAGE_LEFT + 10, y, { width: rightNote ? 340 : PAGE_WIDTH - 10, lineBreak: false });
      if (rightNote) {
        doc.font('Helvetica').fontSize(8.2).fillColor(MUTED)
          .text(rightNote, PAGE_LEFT + 350, y + 2, { width: PAGE_WIDTH - 350, align: 'right', lineBreak: false });
      }
      doc.x = PAGE_LEFT;
      doc.y = y + 20;
    };

    // ---------- Banner ----------
    doc.save().rect(0, 0, 595.28, 76).fill(BRAND).restore();
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#f9e1e1')
      .text('ELITE MOCK TEST  \u2022  CLASS PERFORMANCE REPORT', PAGE_LEFT, 18, { width: 380, lineBreak: false });
    doc.font('Helvetica').fontSize(7.8).fillColor('#f9e1e1')
      .text(`Generated ${formatDateTime(analytics.generatedAt)}`, PAGE_LEFT + 360, 18, { width: PAGE_WIDTH - 360, align: 'right', lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(16.5).fillColor('#ffffff')
      .text(clean(exam.title), PAGE_LEFT, 36, { width: PAGE_WIDTH, ellipsis: true, lineBreak: false });

    doc.x = PAGE_LEFT;
    doc.y = 92;

    // ---------- KPI Strip ----------
    const kpiY = doc.y;
    const kpiH = 60;
    drawRoundedRect(doc, PAGE_LEFT, kpiY, PAGE_WIDTH, kpiH, 6, ZEBRA, BRAND_BORDER, 0.9);
    const s = analytics.summary;
    const kpis = [
      { label: 'ATTEMPTS', value: `${s.submittedCount} / ${s.totalAttempts}`, color: TEXT },
      { label: 'PASS RATE', value: `${s.passRate.toFixed(1)}%`, color: GREEN },
      { label: 'AVERAGE', value: `${s.averageScore.toFixed(1)}%`, color: BRAND_DARK },
      { label: 'MEDIAN', value: `${s.medianScore.toFixed(1)}%`, color: TEXT },
      { label: 'HIGH / LOW', value: `${s.highestScore.toFixed(0)} / ${s.lowestScore.toFixed(0)}`, color: TEXT },
      { label: 'PENDING REV.', value: `${s.pendingReviewCount}`, color: s.pendingReviewCount > 0 ? AMBER : GREEN }
    ];
    const colW = PAGE_WIDTH / kpis.length;
    kpis.forEach((k, i) => {
      const x = PAGE_LEFT + i * colW;
      if (i > 0) {
        doc.save().strokeColor(LIGHT_BORDER).lineWidth(0.75)
          .moveTo(x, kpiY + 11).lineTo(x, kpiY + kpiH - 11).stroke().restore();
      }
      doc.font('Helvetica-Bold').fontSize(6.8).fillColor(MUTED)
        .text(k.label, x + 8, kpiY + 14, { width: colW - 14, lineBreak: false });
      doc.font('Helvetica-Bold').fontSize(13.5).fillColor(k.color)
        .text(k.value, x + 8, kpiY + 29, { width: colW - 14, lineBreak: false });
    });

    doc.x = PAGE_LEFT;
    doc.y = kpiY + kpiH + 18;

    // ---------- Score Distribution ----------
    heading('Score Distribution', `${resultRows.length} scored student(s)`);
    const maxBucket = Math.max(1, ...analytics.scoreSpread.map(b => b.count));
    for (const b of analytics.scoreSpread) {
      ensureSpace(20);
      const y = doc.y;
      const pctOfMax = (b.count / maxBucket) * 100;
      doc.font('Helvetica-Bold').fontSize(8.5).fillColor(TEXT)
        .text(`${b.bucket}%`, PAGE_LEFT + 2, y + 1, { width: 52, lineBreak: false });
      drawProgressBar(doc, PAGE_LEFT + 58, y + 3, 390, 9, pctOfMax, BRAND);
      doc.font('Helvetica-Bold').fontSize(8.5).fillColor(MUTED)
        .text(`${b.count} student${b.count === 1 ? '' : 's'}`, PAGE_LEFT + 455, y + 1, { width: 60, align: 'right', lineBreak: false });
      doc.y = y + 18;
    }
    doc.moveDown(0.9);

    // ---------- Speaking / Typing Snapshot (if any) ----------
    const sp = analytics.speakingReviewQueue;
    const spTotal = sp.pending + sp.processing + sp.review + sp.final + sp.failed;
    if (spTotal > 0 || analytics.typingSummary.responses > 0) {
      ensureSpace(34);
      const stripY = doc.y;
      drawRoundedRect(doc, PAGE_LEFT, stripY, PAGE_WIDTH, 28, 5, '#ffffff', LIGHT_BORDER, 0.75);
      const parts: string[] = [];
      if (spTotal > 0) {
        parts.push(`Speaking: ${sp.final} finalized, ${sp.review} to review, ${sp.pending + sp.processing} queued, ${sp.flaggedCount} flagged`);
      }
      if (analytics.typingSummary.responses > 0) {
        parts.push(`Typing: ${analytics.typingSummary.responses} responses (${analytics.typingSummary.avgWpm} WPM avg, ${analytics.typingSummary.avgAccuracyPct}% acc)`);
      }
      doc.font('Helvetica').fontSize(8).fillColor(TEXT)
        .text(parts.join('   |   '), PAGE_LEFT + 12, stripY + 10, { width: PAGE_WIDTH - 24, lineBreak: false });
      doc.y = stripY + 40;
    }

    // ---------- Class Topic Mastery ----------
    if (analytics.topicMastery.length > 0) {
      heading('Class Topic Mastery', 'Weakest topics first');
      const tTop = doc.y;
      drawRoundedRect(doc, PAGE_LEFT, tTop, PAGE_WIDTH, 21, 4, BRAND_BG, BRAND_BORDER);
      doc.font('Helvetica-Bold').fontSize(7.5).fillColor(BRAND_DARK);
      doc.text('TOPIC', PAGE_LEFT + 8, tTop + 7, { width: 175, lineBreak: false });
      doc.text('AVG ACCURACY', PAGE_LEFT + 190, tTop + 7, { width: 150, lineBreak: false });
      doc.text('STRONG / AVG / WEAK', PAGE_LEFT + 345, tTop + 7, { width: 120, lineBreak: false });
      doc.text('N', PAGE_LEFT + 470, tTop + 7, { width: 35, align: 'right', lineBreak: false });
      doc.y = tTop + 23;

      analytics.topicMastery.forEach((tm, idx) => {
        ensureSpace(22);
        const y = doc.y;
        if (idx % 2 === 1) {
          doc.save().rect(PAGE_LEFT, y, PAGE_WIDTH, 21).fill(ZEBRA).restore();
        }
        const barColor = tm.avgPct >= 70 ? GREEN : tm.avgPct >= 50 ? AMBER : BRAND;
        doc.font('Helvetica-Bold').fontSize(8).fillColor(TEXT)
          .text(clean(tm.topic), PAGE_LEFT + 8, y + 6, { width: 175, ellipsis: true, lineBreak: false });
        drawProgressBar(doc, PAGE_LEFT + 190, y + 8, 95, 6, tm.avgPct, barColor);
        doc.font('Helvetica-Bold').fontSize(7.8).fillColor(TEXT)
          .text(`${tm.avgPct.toFixed(1)}%`, PAGE_LEFT + 291, y + 6, { width: 42, lineBreak: false });
        doc.font('Helvetica').fontSize(7.8).fillColor(MUTED)
          .text(`${tm.strongCount}  /  ${tm.averageCount}  /  ${tm.weakCount}`, PAGE_LEFT + 345, y + 6, { width: 120, lineBreak: false });
        doc.font('Helvetica').fontSize(7.8).fillColor(TEXT)
          .text(`${tm.totalStudents}`, PAGE_LEFT + 470, y + 6, { width: 35, align: 'right', lineBreak: false });
        doc.save().strokeColor(LIGHT_BORDER).lineWidth(0.5)
          .moveTo(PAGE_LEFT, y + 21).lineTo(PAGE_LEFT + PAGE_WIDTH, y + 21).stroke().restore();
        doc.y = y + 21;
      });
      doc.moveDown(1.0);
    }

    // ---------- Hardest Questions ----------
    if (analytics.hardestQuestions.length > 0) {
      heading('Hardest Questions', 'Lowest accuracy rate');
      analytics.hardestQuestions.slice(0, 10).forEach((q, idx) => {
        ensureSpace(26);
        const y = doc.y;
        const label = `${idx + 1}. [${clean(q.topic)}] ${clean(q.promptPreview)}`;
        doc.font('Helvetica').fontSize(7.9).fillColor(TEXT)
          .text(label, PAGE_LEFT + 6, y + 4, { width: 410, ellipsis: true, lineBreak: false });
        doc.font('Helvetica-Bold').fontSize(8).fillColor(q.correctRatePct < 40 ? BRAND_DARK : AMBER)
          .text(`${q.correctRatePct.toFixed(1)}% (${q.attempts})`, PAGE_LEFT + 420, y + 4, { width: 90, align: 'right', lineBreak: false });
        doc.save().strokeColor(LIGHT_BORDER).lineWidth(0.5)
          .moveTo(PAGE_LEFT, y + 19).lineTo(PAGE_LEFT + PAGE_WIDTH, y + 19).stroke().restore();
        doc.y = y + 20;
      });
      doc.moveDown(1.0);
    }

    // ---------- Student Leaderboard ----------
    if (resultRows.length > 0) {
      heading('Student Leaderboard', `${resultRows.length} students`);
      const drawBoardHeader = () => {
        const top = doc.y;
        drawRoundedRect(doc, PAGE_LEFT, top, PAGE_WIDTH, 21, 4, BRAND_BG, BRAND_BORDER);
        doc.font('Helvetica-Bold').fontSize(7.5).fillColor(BRAND_DARK);
        doc.text('#', PAGE_LEFT + 6, top + 7, { width: 24, lineBreak: false });
        doc.text('ROLL NO', PAGE_LEFT + 32, top + 7, { width: 80, lineBreak: false });
        doc.text('STUDENT NAME', PAGE_LEFT + 116, top + 7, { width: 165, lineBreak: false });
        doc.text('C / W / U', PAGE_LEFT + 285, top + 7, { width: 68, lineBreak: false });
        doc.text('SCORE', PAGE_LEFT + 356, top + 7, { width: 52, align: 'right', lineBreak: false });
        doc.text('STATUS', PAGE_LEFT + 416, top + 7, { width: 92, align: 'right', lineBreak: false });
        doc.y = top + 23;
      };
      drawBoardHeader();

      resultRows.forEach((r, idx) => {
        if (doc.y + 20 > PAGE_BOTTOM) {
          doc.addPage();
          doc.x = PAGE_LEFT;
          doc.y = 40;
          drawBoardHeader();
        }
        const y = doc.y;
        if (idx % 2 === 1) {
          doc.save().rect(PAGE_LEFT, y, PAGE_WIDTH, 19).fill(ZEBRA).restore();
        }
        const statusStr = r.status === 'pending_review' ? 'PENDING' : r.passed ? clean(r.gradeLabel || 'PASS') : 'FAIL';
        const statusColor = r.status === 'pending_review' ? AMBER : r.passed ? GREEN : BRAND_DARK;
        doc.font('Helvetica-Bold').fontSize(7.8).fillColor(MUTED)
          .text(`${idx + 1}`, PAGE_LEFT + 6, y + 5, { width: 24, lineBreak: false });
        doc.font('Helvetica').fontSize(7.8).fillColor(TEXT)
          .text(clean(r.rollNo), PAGE_LEFT + 32, y + 5, { width: 80, ellipsis: true, lineBreak: false });
        doc.font('Helvetica-Bold').fontSize(7.8).fillColor(TEXT)
          .text(clean(r.name), PAGE_LEFT + 116, y + 5, { width: 165, ellipsis: true, lineBreak: false });
        doc.font('Helvetica').fontSize(7.8).fillColor(MUTED)
          .text(`${r.correctCount ?? 0} / ${r.wrongCount ?? 0} / ${r.unansweredCount ?? 0}`, PAGE_LEFT + 285, y + 5, { width: 68, lineBreak: false });
        doc.font('Helvetica-Bold').fontSize(8).fillColor(TEXT)
          .text(`${Number(r.total || 0).toFixed(1)}%`, PAGE_LEFT + 356, y + 5, { width: 52, align: 'right', lineBreak: false });
        doc.font('Helvetica-Bold').fontSize(7.2).fillColor(statusColor)
          .text(statusStr, PAGE_LEFT + 416, y + 5.5, { width: 92, align: 'right', lineBreak: false });
        doc.save().strokeColor(LIGHT_BORDER).lineWidth(0.5)
          .moveTo(PAGE_LEFT, y + 19).lineTo(PAGE_LEFT + PAGE_WIDTH, y + 19).stroke().restore();
        doc.y = y + 19;
      });
    }

    addFooters(doc, `Elite Mock Test  \u2022  Class Summary Report  \u2022  ${clean(exam.title)}`);
    doc.end();
  });
}
