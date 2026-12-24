import { writeFileSync } from 'node:fs';
import { builtPageMarks, PAGE_MARKS_FILE } from './page-marks-build.ts';

writeFileSync(PAGE_MARKS_FILE, await builtPageMarks());
