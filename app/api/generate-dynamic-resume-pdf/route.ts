import { NextRequest, NextResponse } from 'next/server';
import { promises as fs } from 'fs';
import path from 'path';
import OpenAI from 'openai';
import { z } from 'zod';
import { zodTextFormat } from 'openai/helpers/zod';
import { PDFDocument, StandardFonts, rgb, type PDFPage } from 'pdf-lib';

export const runtime = 'nodejs';

const MODEL = process.env.OPENAI_VERSION || 'gpt-4o'; // Updated to a current valid model default
const MAX_HIGHLIGHT_KEYWORDS = 40;
const PROFILE_FILES = ['profile1.txt'];

const ResumeHeaderSchema = z.object({
  headline: z.string(),
  name: z.string(),
  email: z.string(),
  phone: z.string(),
  location: z.string(),
  linkedin: z.string().nullable(),
});

const ExperienceSchema = z.object({
  title: z.string(),
  company: z.string(),
  dateRange: z.string(),
  bullets: z.array(z.string()).default([]),
});

const EducationSchema = z.object({
  degree: z.string(),
  school: z.string(),
  details: z.string().nullable(),
});

const TailoredSkillCategorySchema = z.object({
  category: z.string(),
  items: z.array(z.string()).default([]),
});

const TailoredResumeSchema = z.object({
  header: ResumeHeaderSchema,
  summary: z.string(),
  highlight_keywords: z.array(z.string()).default([]),
  skills: z.array(TailoredSkillCategorySchema).default([]),
  experience: z.array(ExperienceSchema).default([]),
  education: z.array(EducationSchema).default([]),
});

type TailoredResume = z.infer<typeof TailoredResumeSchema>;

type ResumeHeader = {
  headline: string;
  name: string;
  email: string;
  phone: string;
  location: string;
  linkedin: string | null;
};

type ExperienceItem = {
  title: string;
  company: string;
  dateRange: string;
  bullets: string[];
};

type EducationItem = {
  degree: string;
  school: string;
  details: string | null;
};

type SkillCategory = {
  category: string;
  items: string[];
};

type StyledRun = {
  text: string;
  bold: boolean;
};

type StyledToken = {
  text: string;
  bold: boolean;
};

type ProfileInput = {
  profileFile: string;
  profileLabel: string;
  baseResume: string;
};

function normalizeLineEndings(text: string) {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function cleanPdfText(value: string): string {
  return (value || '')
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u00A0/g, ' ') 
    .replace(/[\u2022\u25E6\u25AA]/g, '-')
    .replace(/\t/g, ' ')
    .normalize('NFKD')
    .replace(/[^\x20-\x7E\n]/g, ' ') 
    .replace(/[ ]{2,}/g, ' ')
    .trim();
}

function cleanBullet(value: string): string {
  return cleanPdfText(value.replace(/^[-*•\s]+/, ''));
}

function capitalizeSentenceStarts(value: string): string {
  return value.replace(/(^|[.!?]\s+)([a-z])/g, (_match, prefix: string, letter: string) => {
    return `${prefix}${letter.toUpperCase()}`;
  });
}

function sanitizeResumeVoice(value: string): string {
  let clean = cleanPdfText(value);

  clean = clean
    .replace(/\b(?:he|she|they)\s+is\s+targeting\b/gi, 'Targeting')
    .replace(/\b(?:he|she|they)\s+has\s+/gi, '')
    .replace(/\b(?:he|she|they)\s+(?:is|are|was|were|will be)\s+/gi, '')
    .replace(/\b(?:his|her|their)\s+background\s+spans\b/gi, 'Background spans')
    .replace(/\b(?:his|her|their)\s+background\s+includes\b/gi, 'Background includes')
    .replace(/\b(?:his|her|their)\s+experience\s+spans\b/gi, 'Experience spans')
    .replace(/\b(?:his|her|their)\s+experience\s+includes\b/gi, 'Experience includes')
    .replace(/\b(?:his|her|their)\s+focus\s+is\b/gi, 'Focus is')
    .replace(/\b(?:his|her|their)\s+/gi, '')
    .replace(/\b(?:he|she|they)\s+/gi, '')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return capitalizeSentenceStarts(clean);
}

function replaceUnsupportedMatch(
  value: string,
  pattern: RegExp,
  supportedMetricKeys: Set<string>,
  replacement: string | ((match: string, ...groups: string[]) => string),
) {
  return value.replace(pattern, (match: string, ...args: string[]) => {
    return typeof replacement === 'function' ? replacement(match, ...args) : replacement;
  });
}

function sanitizeTailoredBullet(value: string) {
  return sanitizeResumeVoice(cleanBullet(value));
}

function dedupeStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];

  for (const raw of values) {
    const v = cleanPdfText(raw);
    const key = v.toLowerCase();
    if (!v || seen.has(key)) continue;
    seen.add(key);
    out.push(v);
  }

  return out;
}

function sanitizeTailoredSummary(value: string, fallback: string) {
  const normalized = normalizeLineEndings(value || '');
  const summaryStartMatch = normalized.match(/\bSummary\s*:/i);
  const afterSummaryLabel = summaryStartMatch
    ? normalized.slice(summaryStartMatch.index! + summaryStartMatch[0].length)
    : normalized;

  const endMarkers = [
    /\bProfessional Experience\s*:/i,
    /\bSkills\s*:/i,
    /\bEducation\s*:/i,
  ];

  let summaryOnly = afterSummaryLabel;
  let endIndex = summaryOnly.length;

  for (const marker of endMarkers) {
    const match = marker.exec(summaryOnly);
    if (match?.index !== undefined) {
      endIndex = Math.min(endIndex, match.index);
    }
  }

  summaryOnly = sanitizeResumeVoice(summaryOnly.slice(0, endIndex).replace(/\s+/g, ' '));
  return summaryOnly || sanitizeResumeVoice(fallback);
}

function wrapText(text: string, font: any, size: number, maxWidth: number): string[] {
  const clean = cleanPdfText(text);
  if (!clean) return [];

  const words = clean.split(/\s+/);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const test = current ? `${current} ${word}` : word;
    const width = font.widthOfTextAtSize(test, size);

    if (width <= maxWidth || !current) {
      current = test;
    } else {
      lines.push(current);
      current = word;
    }
  }

  if (current) lines.push(current);
  return lines;
}

function sanitizeFilenamePart(value: string) {
  return cleanPdfText(value).replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'Resume';
}

function profileLabelFromFile(profileFile: string) {
  return path.basename(profileFile, path.extname(profileFile));
}

async function readProfileInput(profileFile: string): Promise<ProfileInput> {
  const profilePath = path.join(process.cwd(), profileFile);
  let baseResume = '';

  try {
    baseResume = await fs.readFile(profilePath, 'utf-8');
  } catch (error: any) {
    if (error?.code === 'ENOENT') {
      throw new Error(
        `${profileFile} was not found. Create profile1.txt in the project root.`,
      );
    }
    throw error;
  }

  return {
    profileFile,
    profileLabel: profileLabelFromFile(profileFile),
    baseResume,
  };
}

function buildPrompt(baseResume: string, jobDescription: string) {
  return `
You are an elite technical resume writer and ATS optimization architect specializing in Jobscan keyword matching, recruiter search optimization, and senior engineering resumes.

Your objective: Transform the provided resume into a recruiter-optimized, ATS-maximized JSON resume that strongly matches the exact job description while preserving credibility and ResumeWorded-quality writing.

==================================================
1. ABSOLUTE SYSTEM RULES (MANDATORY)
==================================================
- OUTPUT VALID JSON ONLY. Do not wrap the JSON in markdown code blocks. Start directly with the opening curly brace { and end with }.
- No explanations, introduction, or commentary.
- NEVER fabricate employers, degrees, titles, dates, or certifications. 
- You may conservatively infer metrics (scale, team size, % improvements) only if realistically supported by the source text. Do not invent wild, unrealistic numbers.

==================================================
2. ATS & DUAL-SCORER STRATEGY (JOBSCAN + RESUMEWORDED)
==================================================
You must satisfy both Jobscan (high keyword match) and ResumeWorded (concise, non-repetitive, impact-driven writing):
- TARGET POSITIONING: Match the headline, summary, skills, and top experience bullets to the exact job family/title in the JD.
- EXHAUSTIVE HARD SKILLS: The "skills" section must contain an extensive inventory of 60-80 hard technical skills (languages, frameworks, libraries, databases, cloud tools, DevOps primitives, protocols). Extract every single technical asset truthfully supported by the base resume or JD.
- PURE HARD TECH MANDATE: Absolutely NO soft skills, professional traits, or process methodologies. Every single item must be a hard tool, technology, language, or technical concept.
- FREQUENCY CAP: Do not repeat any single hard skill or tool more than 3 times across the entire resume (except core programming languages or the target job title). 

==================================================
3. FIELD-SPECIFIC WRITING RULES
==================================================
HEADLINE:
- Maximum 6-14 words. Natural LinkedIn style. Mirror the exact target JD job title.

SUMMARY:
- 3-4 crisp sentences (55-85 words total) establishing career scale immediately.
- Include years of experience, target JD title, and weave in 6-9 high-value exact JD terms naturally.
- Must include top-line engineering metrics.

SKILLS:
- Organize into 6-9 clean technical categories (e.g., Programming Languages, Databases, Cloud & Infrastructure) using exact JD capitalization.
- Aim for 8-12 highly granular technical items per category.
- No duplicate items across categories. 

EXPERIENCE:
- Every role must have 3 to 7 bullets (5-7 for recent/senior roles, 3-4 for older roles).
- Action Verb Diversity: NEVER repeat an action verb within the same job entry.
- Bullet Length: 16-34 words per bullet. Dense, high-signal, zero filler. 
- BULLET FORMULA: [Strong Verb] + [Technical Scope/Mechanism] + [Quantified Business or Technical Impact].
- QUANTITATIVE ANCHOR REQUIREMENT: Every single experience bullet MUST feature at least one concrete engineering primitive metric. Do NOT use abstract percentages without context.

==================================================
5. SOURCE DATA
==================================================
<base_resume>
${baseResume}
</base_resume>

<job_description>
${jobDescription}
</job_description>
`;
}

async function tailorResume(
  client: OpenAI,
  baseResume: string,
  jobDescription: string,
): Promise<TailoredResume> {
  const response = await client.responses.parse({
    model: MODEL,
    instructions:
      'You are a senior technical resume writer and ATS optimization expert. Optimize for ATS match and human readability while keeping every claim realistic and interview-defensible.',
    input: buildPrompt(baseResume, jobDescription),
    text: {
      format: zodTextFormat(TailoredResumeSchema, 'tailored_resume'),
    },
  });
  
  if (!response.output_parsed) {
    throw new Error('Model did not return structured resume data.');
  }

  return response.output_parsed;
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeHighlightKeywords(keywords: string[]) {
  return dedupeStrings(keywords)
    .map((keyword) => keyword.replace(/\s+/g, ' ').trim())
    .filter((keyword) => /[a-z0-9]/i.test(keyword))
    .sort((a, b) => b.length - a.length);
}

function splitStyledRunsByKeywords(text: string, keywords: string[]): StyledRun[] {
  const clean = cleanPdfText(text);
  if (!clean) return [];

  const normalizedKeywords = normalizeHighlightKeywords(keywords);
  if (!normalizedKeywords.length) return [{ text: clean, bold: false }];

  const keywordPattern = normalizedKeywords.map(escapeRegExp).join('|');
  const keywordRegex = new RegExp(`(?<![A-Za-z0-9])(?:${keywordPattern})(?![A-Za-z0-9])`, 'gi');
  const runs: StyledRun[] = [];
  let lastIndex = 0;

  for (const match of clean.matchAll(keywordRegex)) {
    const index = match.index;
    const value = match[0];
    if (index === undefined || !value) continue;

    if (index > lastIndex) {
      runs.push({
        text: clean.slice(lastIndex, index),
        bold: false,
      });
    }

    runs.push({
      text: value,
      bold: true,
    });
    lastIndex = index + value.length;
  }

  if (lastIndex < clean.length) {
    runs.push({
      text: clean.slice(lastIndex),
      bold: false,
    });
  }

  return runs.length ? runs : [{ text: clean, bold: false }];
}

function tokenizeStyledRuns(runs: StyledRun[]): StyledToken[] {
  const tokens: StyledToken[] = [];

  for (const run of runs) {
    const parts = run.text.split(/(\n|\s+|-)/).filter((p) => p.length > 0);

    for (const part of parts) {
      const token: StyledToken = {
        text: part,
        bold: run.bold,
      };

      const prev = tokens[tokens.length - 1];

      if (prev && !/^\s+$/.test(prev.text) && /^[,.;:!?%\)\]\}]+$/.test(token.text)) {
        prev.text += token.text;
        continue;
      }

      tokens.push(token);
    }
  }

  return tokens;
}

function wrapStyledRuns(
  runs: StyledRun[],
  fontRegular: any,
  fontBold: any,
  size: number,
  maxWidth: number,
): StyledToken[][] {
  const lines: StyledToken[][] = [];
  let currentLine: StyledToken[] = [];
  let currentWidth = 0;

  const flush = () => {
    if (currentLine.length) {
      lines.push(currentLine);
      currentLine = [];
      currentWidth = 0;
    }
  };

  for (const run of runs) {
    const font = run.bold ? fontBold : fontRegular;
    const parts = run.text.split(/(\s+)/);

    for (const part of parts) {
      if (!part) continue;

      const isSpace = /^\s+$/.test(part);
      const width = font.widthOfTextAtSize(part, size);

      if (part.includes('\n')) {
        flush();
        continue;
      }

      if (isSpace) {
        if (currentLine.length) {
          currentLine.push({ text: part, bold: run.bold });
          currentWidth += width;
        }
        continue;
      }

      if (currentWidth + width > maxWidth && currentLine.length > 0) {
        flush();
      }

      currentLine.push({ text: part, bold: run.bold });
      currentWidth += width;
    }
  }

  flush();
  return lines;
}

function wrapStyledText(
  text: string,
  keywords: string[],
  fontRegular: any,
  fontBold: any,
  size: number,
  maxWidth: number,
): StyledToken[][] {
  return wrapStyledRuns(
    splitStyledRunsByKeywords(text, keywords),
    fontRegular,
    fontBold,
    size,
    maxWidth,
  );
}

function drawStyledLine(
  page: PDFPage,
  tokens: StyledToken[],
  x: number,
  y: number,
  size: number,
  fontRegular: any,
  fontBold: any,
  color: any,
  options?: {
    justify?: boolean;
    targetWidth?: number;
  },
) {
  let offsetX = x;
  const whitespaceTokens = tokens.filter((token) => /^\s+$/.test(token.text));
  const rawWidth = tokens.reduce((total, token) => {
    const font = token.bold ? fontBold : fontRegular;
    return total + font.widthOfTextAtSize(token.text, size);
  }, 0);
  const extraSpacePerGap =
    options?.justify && options.targetWidth && whitespaceTokens.length > 0 && rawWidth < options.targetWidth
      ? (options.targetWidth - rawWidth) / whitespaceTokens.length
      : 0;

  for (const token of tokens) {
    const font = token.bold ? fontBold : fontRegular;
    if (/^\s+$/.test(token.text)) {
      offsetX += font.widthOfTextAtSize(token.text, size) + extraSpacePerGap;
      continue;
    }

    page.drawText(token.text, {
      x: offsetX,
      y,
      size,
      font,
      color,
    });
    offsetX += font.widthOfTextAtSize(token.text, size);
  }
}

function plainTextToTokens(text: string): StyledToken[] {
  return tokenizeStyledRuns([
    {
      text: cleanPdfText(text),
      bold: false,
    },
  ]);
}

function mergeSkillCategories(categories: SkillCategory[]): SkillCategory[] {
  const merged: SkillCategory[] = [];

  for (const { category, items } of categories) {
    const cleanCategory = cleanPdfText(category);
    const cleanItems = dedupeStrings(items);
    if (!cleanCategory || !cleanItems.length) continue;

    const existing = merged.find(
      (entry) => entry.category.toLowerCase() === cleanCategory.toLowerCase(),
    );

    if (existing) {
      existing.items = dedupeStrings([...existing.items, ...cleanItems]);
    } else {
      merged.push({
        category: cleanCategory,
        items: cleanItems,
      });
    }
  }

  return merged;
}

function mergeTailoredResume(tailored: TailoredResume) {
  const highlightKeywords = dedupeStrings(tailored.highlight_keywords).slice(0, MAX_HIGHLIGHT_KEYWORDS);
  const tailoredSkillCategories = mergeSkillCategories(tailored.skills);

  const experience = tailored.experience.map((job) => {
    const bullets = job.bullets
    .map((bullet) => sanitizeTailoredBullet(bullet))
    .filter(Boolean)
    .slice(0, 7);

    return {
      ...job,
      bullets,
    };
  });

  return {
    header: tailored.header,
    summary: sanitizeTailoredSummary(tailored.summary, ''),
    skills: tailoredSkillCategories,
    experience,
    education: tailored.education,
    highlightKeywords,
  };
}

type MergedResume = ReturnType<typeof mergeTailoredResume>;

function formatTailoredResumeText(data: MergedResume) {
  const lines: string[] = [];
  const { header } = data;

  lines.push(header.headline);
  lines.push(header.name);
  lines.push(header.email);
  lines.push(header.phone);
  lines.push(header.location);
  if (header.linkedin) lines.push(header.linkedin);

  if (data.summary) {
    lines.push('', 'Summary:', data.summary);
  }

  const skills = data.skills.filter(({ items }) => items.length);
  if (skills.length) {
    lines.push('', 'Skills:');
    for (const { category, items } of skills) {
      lines.push(`${cleanPdfText(category)}: ${items.map(cleanPdfText).filter(Boolean).join(', ')}`);
    }
  }

  if (data.experience.length) {
    lines.push('', 'Professional Experience:');
    for (const job of data.experience) {
      const title = cleanPdfText(job.title);
      const company = cleanPdfText(job.company);
      const roleHeader = company ? `${title} at ${company}` : title;
      lines.push('', `${roleHeader}: ${cleanPdfText(job.dateRange)}`);
      for (const bullet of job.bullets) {
        lines.push(`- ${cleanBullet(bullet)}`);
      }
    }
  }

  if (data.education.length) {
    lines.push('', 'Education:');
    for (const item of data.education) {
      lines.push('', cleanPdfText(item.degree));
      if (item.school) lines.push(cleanPdfText(item.school));
      if (item.details) lines.push(cleanPdfText(item.details));
    }
  }

  return lines
    .map((line) => cleanPdfText(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

type GeneratedProfileResume = Awaited<ReturnType<typeof generateProfileResume>>;

function buildMultiProfileChatGptPrompt(
  jobTitle: string,
  companyName: string,
  jobDescription: string,
  profiles: GeneratedProfileResume[],
) {
  const profileBlocks = profiles
    .map((profile) => {
      const name = cleanPdfText(profile.candidateName) || profile.profileLabel;
      return `
${profile.profileLabel}: ${name}
Resume:
${profile.tailoredResumeText}
`.trim();
    })
    .join('\n\n---\n\n');

  return `
I am applying for ${cleanPdfText(jobTitle) || 'the role'} at ${cleanPdfText(companyName) || 'the company'}.

Use the job description and all profiles resumes below.

Job description:
${jobDescription}

Profiles:
  ${profileBlocks}
`.trim();
}

async function generateProfileResume(
  client: OpenAI,
  profile: ProfileInput,
  jobDescription: string,
  company: string,
  role: string,
) {
  const tailored = await tailorResume(client, profile.baseResume, jobDescription);
  const merged = mergeTailoredResume(tailored);
  const pdfBytes = await generateResumePdf(merged, profile.profileLabel);
  const tailoredResumeText = formatTailoredResumeText(merged);

  return {
    profileFile: profile.profileFile,
    profileLabel: profile.profileLabel,
    candidateName: merged.header.name,
    fileName: `${merged.header.name.replace(/\s+/g, '_')}_Resume.pdf`,
    pdfBase64: Buffer.from(pdfBytes).toString('base64'),
    tailoredResumeText,
  };
}

type ResumeTemplate = 'profile1' | 'profile2' | 'profile3';

function toResumeTemplate(value: string): ResumeTemplate {
  if (value === 'profile2') return 'profile2';
  if (value === 'profile3') return 'profile3';
  return 'profile1';
}

// -------------------------------------------------------------
// UPDATED PDF GENERATION (ATS & Recruiter Optimized Formatting)
// -------------------------------------------------------------
async function generateResumePdf(data: MergedResume, templateLabel: string): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  const template = toResumeTemplate(templateLabel);

  const [fontSans, fontSansBold] = await (async () => {
    switch (template) {
      case 'profile2':
        return Promise.all([
          pdfDoc.embedFont(StandardFonts.TimesRoman),
          pdfDoc.embedFont(StandardFonts.TimesRomanBold),
        ]);
      default:
        return Promise.all([
          pdfDoc.embedFont(StandardFonts.Helvetica),
          pdfDoc.embedFont(StandardFonts.HelveticaBold),
        ]);
    }
  })();

  // STANDARD ATS MARGINS (0.75 inches = 54 points)
  const PAGE_WIDTH = 612;
  const PAGE_HEIGHT = 792;
  const MARGIN = 54;
  const LEFT = MARGIN;
  const RIGHT = MARGIN;
  const TOP = MARGIN;
  const BOTTOM = MARGIN;
  const CONTENT_WIDTH = PAGE_WIDTH - LEFT - RIGHT;
  const BULLET_WIDTH = CONTENT_WIDTH - 14;
  
  // ADJUSTED HIERARCHY SIZES for Recruiter Scanning
  const NAME_SIZE = template === 'profile3' ? 24 : 26; // Larger name anchor
  const HEADLINE_SIZE = template === 'profile3' ? 14 : 15;
  const HEADLINE_LINE = 20;
  const CONTACT_SIZE = 11;
  const SECTION_SIZE = 14;
  const BODY_SIZE = 11.5;
  const BODY_LINE = 17;
  const BULLET_SIZE = 11;
  const BULLET_LINE = 16.5;
  const JOB_TITLE_SIZE = 12.5;

  const COLORS = {
    background: rgb(1, 1, 1),
    ink: rgb(0, 0, 0),
    body: rgb(0.15, 0.15, 0.15), // Very dark gray for body to ease eye strain
    muted: rgb(0.3, 0.3, 0.3),
    accent: rgb(0, 0, 0),
    rule: rgb(0.75, 0.75, 0.75), // Visual divider color
  };

  let page!: PDFPage;
  let y = 0;

  function newPage() {
    page = pdfDoc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    page.drawRectangle({
      x: 0,
      y: 0,
      width: PAGE_WIDTH,
      height: PAGE_HEIGHT,
      color: COLORS.background,
    });
    y = PAGE_HEIGHT - TOP;
  }

  function getBlockHeight(lineCount: number, lineHeight: number, gap = 8) {
    return lineCount * lineHeight + gap;
  }
  
  function ensureSpace(heightNeeded: number) {
    if (y - heightNeeded < BOTTOM) {
      newPage();
    }
  }

  // UPDATED SECTION HEADING: Adds visual Recruiter HR divider line
  function drawSectionHeading(label: string, keepWithNext = 0) {
    ensureSpace(34 + keepWithNext); // Ensures we don't sever headers from content

    const text = cleanPdfText(label);
    page.drawText(text.toUpperCase(), { // Uppercase sections look cleaner to recruiters
      x: LEFT,
      y,
      size: SECTION_SIZE,
      font: fontSansBold,
      color: COLORS.accent,
    });

    y -= 6;
    
    // Draw Horizontal Line (Rule) - Loved by Recruiters, Ignored safely by ATS
    page.drawLine({
      start: { x: LEFT, y },
      end: { x: PAGE_WIDTH - RIGHT, y },
      thickness: 1,
      color: COLORS.rule,
    });

    y -= 18; // Spacing beneath the line
  }

  function drawPlainLines(lines: string[], x: number, size: number, lineHeight: number, font: any, color: any) {
    for (const line of lines) {
      drawStyledLine(page, plainTextToTokens(line), x, y, size, font, font, color);
      y -= lineHeight;
    }
  }

  function drawCenteredLine(text: string, size: number, font: any, color: any) {
    const clean = cleanPdfText(text);
    if (!clean) return;
    const width = font.widthOfTextAtSize(clean, size);
    const x = Math.max(LEFT, (PAGE_WIDTH - width) / 2);
    page.drawText(clean, { x, y, size, font, color });
  }

  function drawCenteredLines(lines: string[], size: number, lineHeight: number, font: any, color: any) {
    for (const line of lines) {
      drawCenteredLine(line, size, font, color);
      y -= lineHeight;
    }
  }

  function drawStyledParagraph(text: string, width: number, size = BODY_SIZE, lineHeight = BODY_LINE, keywords: string[] = []) {
    const lines = wrapStyledText(text, keywords, fontSans, fontSansBold, size, width);
    for (const line of lines) {
      drawStyledLine(page, line, LEFT, y, size, fontSans, fontSansBold, COLORS.body);
      y -= lineHeight;
    }
  }

  function drawHeader() {
    const name = cleanPdfText(data.header.name);
    const headline = cleanPdfText(data.header.headline);
    const email = cleanPdfText(data.header.email);
    const phone = cleanPdfText(data.header.phone);
    const location = cleanPdfText(data.header.location);
    const linkedin = cleanPdfText(data.header.linkedin || '');

    if (template === 'profile2' || template === 'profile3') {
      const contactLine = [email, phone, location, linkedin].filter(Boolean).join('  |  ');
      const nameLines = name ? wrapText(name, fontSansBold, NAME_SIZE, CONTENT_WIDTH) : [];
      const headlineLines = headline ? wrapText(headline, fontSans, HEADLINE_SIZE, CONTENT_WIDTH) : [];
      const contactLines = contactLine ? wrapText(contactLine, fontSans, CONTACT_SIZE, CONTENT_WIDTH) : [];

      const needed = Math.max(40, nameLines.length * 30) + headlineLines.length * 20 + contactLines.length * 16 + 20;
      ensureSpace(needed);

      if (nameLines.length) drawCenteredLines(nameLines, NAME_SIZE, 30, fontSansBold, COLORS.ink);
      if (headlineLines.length) drawCenteredLines(headlineLines, HEADLINE_SIZE, 20, fontSans, COLORS.ink);
      if (contactLines.length) drawCenteredLines(contactLines, CONTACT_SIZE, 16, fontSans, COLORS.muted);

      y -= 26; // Generous space after header
      return;
    }

    const contactItems = [email, phone, location, linkedin].filter(Boolean);
    const nameLines = name ? wrapText(name, fontSansBold, NAME_SIZE, CONTENT_WIDTH) : [];
    const headlineLines = headline ? wrapText(headline, fontSansBold, HEADLINE_SIZE, CONTENT_WIDTH) : [];
    const contactLineGroups = contactItems.map((item) => wrapText(item, fontSans, CONTACT_SIZE, CONTENT_WIDTH));

    const needed = Math.max(40, nameLines.length * 30) + headlineLines.length * HEADLINE_LINE + contactLineGroups.reduce((total, lines) => total + lines.length * 16, 0) + 16;
    ensureSpace(needed);

    if (nameLines.length) drawPlainLines(nameLines, LEFT, NAME_SIZE, 30, fontSansBold, COLORS.ink);
    if (headlineLines.length) drawPlainLines(headlineLines, LEFT, HEADLINE_SIZE, HEADLINE_LINE, fontSansBold, COLORS.ink);

    for (const lines of contactLineGroups) {
      if (!lines.length) continue;
      drawPlainLines(lines, LEFT, CONTACT_SIZE, 16, fontSans, COLORS.muted);
    }

    y -= 24;
  }

  function wrapPlainText(text: string, font: any, size: number, maxWidth: number): string[] {
    const words = text.split(/\s+/);
    const lines: string[] = [];
    let current = '';

    for (const word of words) {
      const test = current ? `${current} ${word}` : word;
      const width = font.widthOfTextAtSize(test, size);
      if (width > maxWidth && current) {
        lines.push(current);
        current = word;
      } else {
        current = test;
      }
    }
    if (current) lines.push(current);
    return lines;
  }

  function drawSummarySection() {
    if (!data.summary) return;

    const lines = wrapStyledText(data.summary, data.highlightKeywords, fontSans, fontSansBold, BODY_SIZE, CONTENT_WIDTH);
    const summaryHeight = lines.length * BODY_LINE + 10;

    drawSectionHeading('Professional Summary', summaryHeight);
    drawStyledParagraph(data.summary, CONTENT_WIDTH, BODY_SIZE, BODY_LINE, data.highlightKeywords);
    y -= 16;
  }

  function drawSkillsSection() {
    const sections = data.skills.filter(({ items }) => items.length);
    if (!sections.length) return;

    const wrapSkillCategory = (category: string, items: string[]) =>
      wrapStyledRuns(
        [
          { text: `${cleanPdfText(category)}: `, bold: true },
          ...splitStyledRunsByKeywords(items.map(cleanPdfText).filter(Boolean).join(', '), data.highlightKeywords),
        ],
        fontSans, fontSansBold, BODY_SIZE, BULLET_WIDTH,
      );
      
    const firstLines = wrapSkillCategory(sections[0].category, sections[0].items);
    const firstSectionHeight = Math.max(BODY_LINE, firstLines.length * BODY_LINE) + 8;

    drawSectionHeading('Technical Skills', firstSectionHeight);

    for (const { category, items } of sections) {
      const lines = wrapSkillCategory(category, items);
      const height = Math.max(BODY_LINE, lines.length * BODY_LINE) + 6;
      ensureSpace(height);

      for (let i = 0; i < lines.length; i++) {
        if (i === 0) {
          page.drawText('•', { x: LEFT, y, size: BODY_SIZE, font: fontSansBold, color: COLORS.muted });
        }
        drawStyledLine(page, lines[i], LEFT + 14, y, BODY_SIZE, fontSans, fontSansBold, COLORS.body);
        y -= BODY_LINE;
      }
      y -= 4; // slight separation between categories
    }
    y -= 12;
  }

  function drawExperienceSection() {
    if (!data.experience.length) return;

    const first = data.experience[0];
    const firstHeader = cleanPdfText([first.title, first.company, first.dateRange].filter(Boolean).join(' | '));
    const firstLines = wrapPlainText(firstHeader, fontSansBold, JOB_TITLE_SIZE, CONTENT_WIDTH);
    const firstHeight = getBlockHeight(firstLines.length, 20, 40);

    drawSectionHeading('Professional Experience', firstHeight);

    for (const job of data.experience) {
      const title = cleanPdfText(job.title);
      const company = cleanPdfText(job.company);
      const dateRange = cleanPdfText(job.dateRange);

      const roleHeader = cleanPdfText([title, company, dateRange].filter(Boolean).join('  |  '));
      const roleLines = wrapPlainText(roleHeader, fontSansBold, JOB_TITLE_SIZE, CONTENT_WIDTH);
      const headerHeight = roleLines.length * 20;

      ensureSpace(headerHeight + 14);

      drawPlainLines(roleLines, LEFT, JOB_TITLE_SIZE, 20, fontSansBold, COLORS.ink);
      y -= 6; // Space between title and first bullet

      for (const bulletText of job.bullets) {
        const cleaned = cleanBullet(bulletText);
        const lines = wrapStyledText(cleaned, data.highlightKeywords, fontSans, fontSansBold, BULLET_SIZE, BULLET_WIDTH);
        const blockHeight = getBlockHeight(lines.length, BULLET_LINE, 8);

        if (y - blockHeight < BOTTOM) {
          newPage();
        }

        let firstLine = true;
        for (const line of lines) {
          page.drawText(firstLine ? '•' : ' ', { x: LEFT + 4, y, size: BULLET_SIZE, font: fontSans, color: COLORS.muted }); // Bullet indent
          drawStyledLine(page, line, LEFT + 18, y, BULLET_SIZE, fontSans, fontSansBold, COLORS.body);
          firstLine = false;
          y -= BULLET_LINE;
        }
        y -= 6; // Spacing between bullets
      }
      y -= 16; // Major spacing between jobs
    }
  }

  function drawEducationSection() {
    if (!data.education.length) return;

    const first = data.education[0];
    const firstDegreeLines = wrapText(first.degree, fontSansBold, BODY_SIZE + 0.5, CONTENT_WIDTH);
    const firstSchoolLines = wrapText(first.school, fontSans, BODY_SIZE, CONTENT_WIDTH);
    const firstItemHeight = firstDegreeLines.length * 16 + firstSchoolLines.length * 15 + 16;

    drawSectionHeading('Education', firstItemHeight);

    for (const item of data.education) {
      const degreeLines = wrapText(item.degree, fontSansBold, BODY_SIZE + 0.5, CONTENT_WIDTH);
      const schoolLines = wrapText(item.school, fontSans, BODY_SIZE, CONTENT_WIDTH);
      const detailLines = item.details ? wrapText(item.details, fontSans, BODY_SIZE - 0.5, CONTENT_WIDTH) : [];
      const height = degreeLines.length * 16 + schoolLines.length * 15 + detailLines.length * 14 + 16;
      
      ensureSpace(height);

      drawPlainLines(degreeLines, LEFT, BODY_SIZE + 0.5, 16, fontSansBold, COLORS.ink);
      drawPlainLines(schoolLines, LEFT, BODY_SIZE, 15, fontSans, COLORS.muted);
      drawPlainLines(detailLines, LEFT, BODY_SIZE - 0.5, 14, fontSans, COLORS.body);
      y -= 16;
    }
  }

  newPage();
  drawHeader();
  drawSummarySection();
  drawSkillsSection();
  drawExperienceSection();
  drawEducationSection();

  return pdfDoc.save();
}

export async function POST(req: NextRequest) {
  try {
    if (!process.env.OPENAI_API_KEY) {
      return NextResponse.json({ error: 'OPENAI_API_KEY is not set.' }, { status: 500 });
    }

    const formData = await req.formData();
    const jobDescription = String(formData.get('job_description') || '').trim();
    const company = String(formData.get('company') || 'Company').trim();
    const role = String(formData.get('role') || 'Role').trim();
    const responseFormat = String(formData.get('response_format') || '').trim();

    if (!jobDescription) {
      return NextResponse.json({ error: 'job_description is required.' }, { status: 400 });
    }

    const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    const requestedProfileFiles = responseFormat === 'chatgpt_json' ? PROFILE_FILES : [PROFILE_FILES[0]];
    const profileInputs = await Promise.all(requestedProfileFiles.map(readProfileInput));
    const generatedProfiles = await Promise.all(
      profileInputs.map((profile) => generateProfileResume(client, profile, jobDescription, company, role)),
    );

    if (responseFormat === 'chatgpt_json') {
      const chatGptPrompt = buildMultiProfileChatGptPrompt(role, company, jobDescription, generatedProfiles);
      const profiles = generatedProfiles;
      const firstProfile = profiles[0];

      return NextResponse.json({
        profiles,
        fileName: firstProfile?.fileName || '',
        pdfBase64: firstProfile?.pdfBase64 || '',
        tailoredResumeText: profiles.map((profile) => profile.tailoredResumeText).join('\n\n'),
        chatGptPrompt,
      });
    }

    const firstProfile = generatedProfiles[0];

    return new NextResponse(Buffer.from(firstProfile.pdfBase64, 'base64'), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${firstProfile.fileName}"`,
      },
    });
  } catch (error: any) {
    console.error('Resume tailoring error:', error);
    return NextResponse.json(
      { error: 'Failed to generate tailored resume PDF.', details: error?.message || 'Unknown error' },
      { status: 500 },
    );
  }
}