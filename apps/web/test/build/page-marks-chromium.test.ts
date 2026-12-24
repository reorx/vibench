import { chromium } from 'playwright';
import { describe } from 'vitest';
import { checkPageMarks } from './page-marks-checks.ts';

describe('标注脚本（Chromium）', () => checkPageMarks(chromium));
