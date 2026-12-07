import { readFileSync } from 'fs';
import { join } from 'path';

import { OPENCC_LICENSE_TEXT } from '../openccLicense';

// The in-app license text is generated from the notice file shipped beside the source, so the two
// distributions of the OpenCC data license cannot drift apart.
it('shows the same OpenCC license text as the notice file', () => {
  const notice = readFileSync(
    join(__dirname, '../../../THIRD_PARTY_NOTICES/OpenCC-Apache-2.0.txt'),
    'utf8',
  );
  expect(OPENCC_LICENSE_TEXT).toBe(notice);
  expect(OPENCC_LICENSE_TEXT).toContain('Apache License');
});
