import { webkit } from 'playwright';
import { describe } from 'vitest';
import { checkPageSteps } from './page-steps-checks.ts';

describe('原型自己的步骤（WebKit）', () => checkPageSteps(webkit));
