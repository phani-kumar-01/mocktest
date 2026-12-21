import PDFDocument from 'pdfkit';
import { getStudentAnalysis } from '../results/index.js';
import { uploadObject, getObject, isStorageAvailable } from '../../lib/storage.js';

const PAGE_LEFT = 40;
const PAGE_WIDTH = 515; // A4 (595pt) minus 40pt margins
const PAGE_BOTTOM = 786; // content must stop above the footer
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
const AMBER = '#b45309';
const AMBER_BG = '#fffbeb';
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

export async function generateStudentReportPdf(
  examId: string,
  studentId: string,
  options: { force?: boolean } = {}
): Promise<Buffer> {
  const cacheKey = `reports/${examId}/${studentId}.pdf`;

  if (isStorageAvailable && !options.force) {
    try {
      const cached = await getObject(cacheKey);
      if (cached && cached.length > 4 && cached.subarray(0, 4).toString() === '%PDF') {
        return cached;
      }
    } catch {
      // Cache miss or transient storage error — fall through and regenerate cleanly
    }
  }

  const analysis = await getStudentAnalysis(examId, studentId);

  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({ margin: 40, size: 'A4', bufferPages: true });
    const chunks: Buffer[] = [];

    doc.on('data', chunk => chunks.push(chunk));
    doc.on('end', () => {
      const buffer = Buffer.concat(chunks);
      if (isStorageAvailable) {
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
      doc.font('Helvetica-Bold').fontSize(12).fillColor(TEXT)
        .text(text, PAGE_LEFT + 10, y, { width: rightNote ? 360 : PAGE_WIDTH - 10, lineBreak: false });
      if (rightNote) {
        doc.font('Helvetica').fontSize(8.5).fillColor(MUTED)
          .text(rightNote, PAGE_LEFT + 370, y + 2, { width: PAGE_WIDTH - 370, align: 'right', lineBreak: false });
      }
      doc.x = PAGE_LEFT;
      doc.y = y + 21;
    };

    // ---------- Top Brand Banner ----------
    doc.save().rect(0, 0, 595.28, 72).fill(BRAND).restore();
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#f9e1e1')
      .text('ELITE MOCK TEST  \u2022  PERFORMANCE REPORT', PAGE_LEFT, 18, { width: PAGE_WIDTH, lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(17).fillColor('#ffffff')
      .text(clean(analysis.examTitle), PAGE_LEFT, 33, { width: PAGE_WIDTH, ellipsis: true, lineBreak: false });

    doc.x = PAGE_LEFT;
    doc.y = 88;

    // ---------- Student Info Strip ----------
    const infoY = doc.y;
    drawRoundedRect(doc, PAGE_LEFT, infoY, PAGE_WIDTH, 48, 6, ZEBRA, BRAND_BORDER);

    doc.font('Helvetica-Bold').fontSize(8).fillColor(MUTED)
      .text('STUDENT NAME', PAGE_LEFT + 14, infoY + 10, { width: 250, lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(11).fillColor(TEXT)
      .text(clean(analysis.studentName), PAGE_LEFT + 14, infoY + 23, { width: 270, ellipsis: true, lineBreak: false });

    doc.font('Helvetica-Bold').fontSize(8).fillColor(MUTED)
      .text('ROLL NUMBER', PAGE_LEFT + 300, infoY + 10, { width: 100, lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(11).fillColor(TEXT)
      .text(clean(analysis.rollNo), PAGE_LEFT + 300, infoY + 23, { width: 100, lineBreak: false });

    const tabSwitches = analysis.attemptMeta?.tabSwitches || 0;
    const totalViolations = (analysis.attemptMeta?.securityViolations || 0) + tabSwitches;
    doc.font('Helvetica-Bold').fontSize(8).fillColor(MUTED)
      .text('PROCTORING', PAGE_LEFT + 410, infoY + 10, { width: 95, align: 'right', lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(10).fillColor(totalViolations > 0 ? BRAND_DARK : GREEN)
      .text(
        totalViolations > 0 ? `${totalViolations} Violation${totalViolations === 1 ? '' : 's'}` : 'Clean',
        PAGE_LEFT + 410, infoY + 24, { width: 95, align: 'right', lineBreak: false }
      );

    doc.x = PAGE_LEFT;
    doc.y = infoY + 62;

    // ---------- Score Summary Card ----------
    const cardY = doc.y;
    const cardH = 66;
    drawRoundedRect(doc, PAGE_LEFT, cardY, PAGE_WIDTH, cardH, 6, '#ffffff', BRAND_BORDER, 1);

    const cardCols = analysis.assignmentMax > 0
      ? [
          { x: 54, w: 112, label: 'ASSIGNMENT', value: `${analysis.assignmentMarks} / ${analysis.assignmentMax}`, color: TEXT },
          { x: 178, w: 120, label: 'SCALED EXAM', value: `${analysis.examScaled.toFixed(2)} / ${analysis.examMax}`, color: TEXT },
          { x: 310, w: 108, label: 'FINAL TOTAL', value: `${analysis.total.toFixed(2)} / 100`, color: BRAND_DARK },
          { x: 428, w: 115, label: 'STATUS / GRADE', value: analysis.passed ? analysis.gradeLabel : 'Not Passed', color: analysis.passed ? GREEN : BRAND_DARK, small: true },
        ]
      : [
          { x: 56, w: 150, label: 'NORMALISED SCORE', value: `${analysis.examScaled.toFixed(2)} / ${analysis.examMax}`, color: TEXT },
          { x: 222, w: 140, label: 'FINAL PERCENTAGE', value: `${analysis.total.toFixed(2)}%`, color: BRAND_DARK },
          { x: 378, w: 162, label: 'STATUS / GRADE', value: analysis.passed ? analysis.gradeLabel : 'Not Passed', color: analysis.passed ? GREEN : BRAND_DARK, small: true },
        ];

    for (let i = 1; i < cardCols.length; i++) {
      const divX = cardCols[i].x - 10;
      doc.save().strokeColor(LIGHT_BORDER).lineWidth(0.75)
        .moveTo(divX, cardY + 12).lineTo(divX, cardY + cardH - 12).stroke().restore();
    }

    for (const c of cardCols) {
      doc.fillColor(MUTED).font('Helvetica-Bold').fontSize(8)
        .text(c.label, c.x, cardY + 15, { width: c.w, lineBreak: false });
      doc.fillColor(c.color).font('Helvetica-Bold').fontSize(c.small ? 13 : 16)
        .text(clean(c.value), c.x, cardY + (c.small ? 33 : 30), { width: c.w, lineBreak: false });
    }
    doc.x = PAGE_LEFT;
    doc.y = cardY + cardH + 18;

    // ---------- Question Attempt Summary ----------
    heading('Question Attempt Summary');

    const totalQuestions = analysis.totalQuestions ?? analysis.allQuestions?.length ??
      ((analysis.correctCount ?? 0) + (analysis.wrongCount ?? 0) + (analysis.unansweredCount ?? 0));
    const attemptedCount = analysis.attemptedCount ?? (
      analysis.allQuestions
        ? analysis.allQuestions.filter(q => q.studentAnswer !== null && q.studentAnswer !== '').length
        : ((analysis.correctCount ?? 0) + (analysis.wrongCount ?? 0))
    );
    const unattemptedCount = analysis.unansweredCount ?? (totalQuestions - attemptedCount);
    const correctCount = analysis.correctCount ?? (
      analysis.allQuestions ? analysis.allQuestions.filter(q => q.isCorrect).length : 0
    );
    const wrongCount = analysis.wrongCount ?? (
      analysis.allQuestions ? analysis.allQuestions.filter(q => q.studentAnswer && !q.isCorrect).length : 0
    );

    const attemptCardY = doc.y;
    const attemptCardH = 54;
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
      doc.fillColor(MUTED).font('Helvetica-Bold').fontSize(7.5)
        .text(c.label, c.x, attemptCardY + 12, { width: c.w, lineBreak: false });
      doc.fillColor(c.color).font('Helvetica-Bold').fontSize(16)
        .text(c.value, c.x, attemptCardY + 26, { width: c.w, lineBreak: false });
    }
    doc.x = PAGE_LEFT;
    doc.y = attemptCardY + attemptCardH + 18;

    // ---------- Topic Breakdown Table ----------
    const sortedTopics = [...analysis.topicScores].sort((a, b) => {
      const t = String(a.topic).localeCompare(String(b.topic));
      if (t !== 0) return t;
      return difficultyRank(a.subtopic) - difficultyRank(b.subtopic);
    });

    heading('Topic Breakdown', `${sortedTopics.length} areas`);

    const cols = [
      { key: 'topic', title: 'TOPIC', x: 48, w: 185 },
      { key: 'subtopic', title: 'LEVEL', x: 238, w: 80 },
      { key: 'score', title: 'SCORE', x: 326, w: 58 },
      { key: 'pct', title: 'ACCURACY', x: 392, w: 66 },
      { key: 'level', title: 'STATUS', x: 462, w: 84 },
    ] as const;

    const drawTableHeader = () => {
      const top = doc.y;
      drawRoundedRect(doc, PAGE_LEFT, top, PAGE_WIDTH, 22, 4, BRAND_BG, BRAND_BORDER);
      doc.font('Helvetica-Bold').fontSize(8).fillColor(BRAND_DARK);
      for (const c of cols) {
        doc.text(c.title, c.x, top + 7, { width: c.w, lineBreak: false });
      }
      doc.x = PAGE_LEFT;
      doc.y = top + 24;
    };
    drawTableHeader();

    sortedTopics.forEach((t, rowIdx) => {
      const cells: Record<(typeof cols)[number]['key'], string> = {
        topic: clean(t.topic),
        subtopic: clean(t.subtopic) || '-',
        score: `${t.correct} / ${t.total}`,
        pct: `${t.pct.toFixed(0)}%`,
        level: clean(t.level).toUpperCase(),
      };

      doc.font('Helvetica').fontSize(8.5);
      const rowH = Math.max(
        ...cols.map(c => doc.heightOfString(cells[c.key], { width: c.w }))
      ) + 10;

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

      for (const c of cols) {
        let color = TEXT;
        let font = 'Helvetica';
        if (c.key === 'topic') font = 'Helvetica-Bold';
        if (c.key === 'level') {
          font = 'Helvetica-Bold';
          color = t.level === 'strong' ? GREEN : t.level === 'average' ? AMBER : BRAND_DARK;
        }
        doc.font(font).fontSize(8.5).fillColor(color)
          .text(cells[c.key], c.x, y + 5, { width: c.w });
      }

      doc.save().strokeColor(LIGHT_BORDER).lineWidth(0.5)
        .moveTo(PAGE_LEFT, y + rowH).lineTo(PAGE_LEFT + PAGE_WIDTH, y + rowH).stroke().restore();
      doc.x = PAGE_LEFT;
      doc.y = y + rowH;
    });
    doc.moveDown(1.2);

    // ---------- Key Focus Areas ----------
    if (analysis.focusAreas.length > 0) {
      heading('Key Focus Areas for Revision');
      for (const f of analysis.focusAreas.slice(0, 6)) {
        const text = `${clean(f.topic)}${f.subtopic ? ` (${clean(f.subtopic)})` : ''} - ${f.pct.toFixed(0)}% accuracy: ${clean(f.recommendation)}`;
        doc.font('Helvetica').fontSize(8.5);
        const h = doc.heightOfString(text, { width: PAGE_WIDTH - 24 }) + 10;
        ensureSpace(h + 4);
        const y = doc.y;
        drawRoundedRect(doc, PAGE_LEFT, y, PAGE_WIDTH, h, 4, BRAND_BG, BRAND_BORDER, 0.5);
        doc.fillColor(TEXT).text(text, PAGE_LEFT + 12, y + 5, { width: PAGE_WIDTH - 24 });
        doc.y = y + h + 5;
      }
      doc.x = PAGE_LEFT;
      doc.moveDown(0.8);
    }

    // ---------- Questions to Review (ALL missed & unanswered — no 10-question cap!) ----------
    // Build lookup from allQuestions so we can show full option text instead of just "Option B"
    const detailByQid = new Map<string, any>();
    for (const dq of analysis.allQuestions || []) {
      detailByQid.set(dq.questionId, dq);
    }

    const reviewItems = (analysis.allQuestions && analysis.allQuestions.length > 0)
      ? analysis.allQuestions.filter(q => !q.isCorrect)
      : analysis.wrongQuestions.map((w, i) => ({
          ...w,
          index: i + 1,
          subtopic: null,
          options: [] as { key: string; text: string }[]
        }));

    if (reviewItems.length > 0) {
      heading('Questions to Review', `${reviewItems.length} total (${wrongCount} incorrect, ${unattemptedCount} unattempted)`);

      for (let i = 0; i < reviewItems.length; i++) {
        const item = reviewItems[i];
        const detail = detailByQid.get(item.questionId) || item;
        const isUnanswered = !item.studentAnswer;

        const findOptText = (key: string | null | undefined) => {
          if (!key) return '';
          const match = (detail.options || []).find((o: any) => String(o.key).toLowerCase() === String(key).toLowerCase());
          return match ? `${String(key).toUpperCase()}) ${clean(match.text)}` : `Option ${String(key).toUpperCase()}`;
        };

        const qNumLabel = item.index || i + 1;
        const metaText = `[${clean(item.topic)}${item.subtopic ? ` \u2022 ${clean(item.subtopic)}` : ''}]`;
        const bodyText = clean(item.bodyMd);
        const mineText = isUnanswered ? 'Not answered' : findOptText(item.studentAnswer);
        const correctText = findOptText(item.correctAnswer);
        const explText = item.explanationMd ? clean(item.explanationMd) : '';

        // Measure total card height cleanly so a question card never splits across pages
        const innerW = PAGE_WIDTH - 24;
        doc.font('Helvetica-Bold').fontSize(9);
        const bodyH = doc.heightOfString(bodyText, { width: innerW });
        doc.font('Helvetica').fontSize(8.2);
        const mineH = doc.heightOfString(`Your Answer: ${mineText}`, { width: innerW });
        const corrH = doc.heightOfString(`Correct Answer: ${correctText}`, { width: innerW });
        const explH = explText ? doc.heightOfString(`Explanation: ${explText}`, { width: innerW }) + 3 : 0;
        const cardTotalH = 22 + bodyH + 6 + mineH + 2 + corrH + explH + 10;

        ensureSpace(cardTotalH + 6);

        const y = doc.y;
        const statusBg = isUnanswered ? AMBER_BG : BRAND_BG;
        const statusColor = isUnanswered ? AMBER : BRAND_DARK;
        const statusLabel = isUnanswered ? 'UNANSWERED' : 'INCORRECT';

        drawRoundedRect(doc, PAGE_LEFT, y, PAGE_WIDTH, cardTotalH, 5, '#ffffff', LIGHT_BORDER, 0.75);
        // Subtle left status bar
        doc.save().rect(PAGE_LEFT, y + 4, 3, cardTotalH - 8).fill(statusColor).restore();

        // Top row: Q# + topic + status pill
        doc.font('Helvetica-Bold').fontSize(8.5).fillColor(TEXT)
          .text(`Q${qNumLabel}`, PAGE_LEFT + 12, y + 7, { width: 32, lineBreak: false });
        doc.font('Helvetica').fontSize(8).fillColor(MUTED)
          .text(metaText, PAGE_LEFT + 38, y + 7.5, { width: 360, ellipsis: true, lineBreak: false });

        drawRoundedRect(doc, PAGE_LEFT + PAGE_WIDTH - 86, y + 5, 76, 14, 3, statusBg);
        doc.font('Helvetica-Bold').fontSize(6.8).fillColor(statusColor)
          .text(statusLabel, PAGE_LEFT + PAGE_WIDTH - 86, y + 8.5, { width: 76, align: 'center', lineBreak: false });

        // Question text
        let cy = y + 23;
        doc.font('Helvetica-Bold').fontSize(9).fillColor(TEXT)
          .text(bodyText, PAGE_LEFT + 12, cy, { width: innerW });
        cy += bodyH + 6;

        // Your answer
        doc.font('Helvetica').fontSize(8.2).fillColor(isUnanswered ? AMBER : BRAND_DARK)
          .text(`Your Answer: ${mineText}`, PAGE_LEFT + 12, cy, { width: innerW });
        cy += mineH + 2;

        // Correct answer
        doc.font('Helvetica-Bold').fontSize(8.2).fillColor(GREEN)
          .text(`Correct Answer: ${correctText}`, PAGE_LEFT + 12, cy, { width: innerW });
        cy += corrH;

        // Explanation (optional)
        if (explText) {
          cy += 3;
          doc.font('Helvetica').fontSize(7.8).fillColor(MUTED)
            .text(`Explanation: ${explText}`, PAGE_LEFT + 12, cy, { width: innerW });
        }

        doc.x = PAGE_LEFT;
        doc.y = y + cardTotalH + 7;
      }
    }

    // ---------- Footer on Every Page ----------
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      const prevBottom = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      doc.save().strokeColor(LIGHT_BORDER).lineWidth(0.5)
        .moveTo(PAGE_LEFT, FOOTER_Y - 7).lineTo(PAGE_LEFT + PAGE_WIDTH, FOOTER_Y - 7).stroke().restore();
      doc.font('Helvetica').fontSize(7.5).fillColor(MUTED).text(
        `Elite Mock Test  \u2022  Automated Student Performance Report`,
        PAGE_LEFT, FOOTER_Y, { width: 350, lineBreak: false }
      );
      doc.font('Helvetica-Bold').fontSize(7.5).fillColor(MUTED).text(
        `Page ${i + 1} of ${range.count}`,
        PAGE_LEFT + 360, FOOTER_Y, { width: PAGE_WIDTH - 360, align: 'right', lineBreak: false }
      );
      doc.page.margins.bottom = prevBottom;
    }

    doc.end();
  });
}
