import { chromium } from 'playwright';
import { describe } from 'vitest';
import { checkPageSteps } from './page-steps-checks.ts';

describe('原型自己的步骤（Chromium）', () => checkPageSteps(chromium));
