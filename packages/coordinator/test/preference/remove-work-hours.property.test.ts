import { expect, it } from '@vibench/test-kit';
import { removeWorkHours } from '../../src/preference/remove-work-hours.ts';
import { fc } from '../support/property.ts';

it('keeps surrounding lines and comments intact, including the next key after a block list', () => {
  fc.assert(
    fc.property(
      fc.constantFrom('router', 'coordinator'),
      fc.constantFrom('\n', '\r\n'),
      fc.boolean(),
      fc.stringMatching(/^[A-Za-z0-9 ]{1,30}$/),
      (owner, eol, bom, comment) => {
        const prefix = (bom ? '\uFEFF' : '') + owner + ':' + eol + '  # work_hours: []' + eol;
        const suffix = ['', '# ' + comment, '  notify: false', 'guidelines: |', '  work_hours: []'].join(eol);
        const file = prefix + ['  work_hours:', '    - "22:00-03:30" # night', ''].join(eol) + suffix;
        const after = prefix + '  # night' + eol + suffix;
        expect(removeWorkHours(file)).toBe(after);
        expect(removeWorkHours(after)).toBe(after);
      },
    ),
  );
});

it('keeps a final comment without a newline, or removes the last key of a flow mapping', () => {
  expect(removeWorkHours('router:\n  work_hours: [] # none')).toBe('router:\n  {} # none');
  expect(removeWorkHours('router: {notify: true, work_hours: []}')).toBe('router: {notify: true}');
  expect(removeWorkHours('router: {notify: true, # retained, too\n  work_hours: []}')).toBe(
    'router: {notify: true # retained, too\n  }',
  );
  expect(removeWorkHours('router: {work_hours: [ # night\n  "23:00-00:00"], notify: true}')).toBe(
    'router: { # night\n  notify: true}',
  );
});
