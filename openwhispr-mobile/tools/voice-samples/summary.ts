/** Lays the scored rows out as summary.md. */
export interface Row {
  memo: string | null;
  script: number;
  engine: string | null;
  dictionary: 'empty' | 'names';
  stage: 'transcript' | 'cleaned';
  output: 'transcript' | 'uncleaned' | 'app' | 'model';
  text: string;
  skipped?: string;
}

export interface ScoredRow extends Row {
  edits: number;
  words: number;
  missing: string[];
  retracted: string[];
  unheard: string[];
}

export interface MemoInfo {
  label: string;
  headphones: boolean;
  setup: 'quiet' | 'noisy';
  scripts: number[];
}

export interface ReadInfo {
  memo: string;
  script: number;
  seconds: number;
  match: number;
  takes: number;
  partial: number;
  missingEdges: number;
  unheard: string[];
}

const ENGINES = ['parakeet-v2', 'parakeet-v3', 'whisper-base'];

const table = (head: string[], rows: (string | number)[][]): string =>
  [head, head.map(() => '---'), ...rows].map((r) => `| ${r.join(' | ')} |`).join('\n');

const wer = (rows: ScoredRow[]): string => {
  const words = rows.reduce((n, r) => n + r.words, 0);
  const edits = rows.reduce((n, r) => n + r.edits, 0);
  return words ? `${((100 * edits) / words).toFixed(1)}% (${edits}/${words})` : '-';
};

const listed = (rows: ScoredRow[], key: 'missing' | 'retracted'): string => {
  const counts = new Map<string, number>();
  for (const word of rows.flatMap((r) => r[key])) counts.set(word, (counts.get(word) ?? 0) + 1);
  return [...counts].map(([w, n]) => (n > 1 ? `${w} x${n}` : w)).join(', ') || 'none';
};

export const missingReads = (reads: ReadInfo[], memos: MemoInfo[]): string[] =>
  memos.flatMap((m) =>
    m.scripts
      .filter((id) => !reads.some((r) => r.memo === m.label && r.script === id))
      .map((id) => `${m.label}, script ${id}`),
  );

// The rows of the inputs Apple's model answered, so every column compares the same ones.
const answered = (rows: ScoredRow[], replies: ScoredRow[]): ScoredRow[] =>
  rows.filter((r) =>
    replies.some((m) => m.script === r.script && m.memo === r.memo && m.engine === r.engine),
  );

// A run in which the model never answered has compared nothing, though every row has a fallback.
export const cleanupGaps = (rows: ScoredRow[]): string[] =>
  [
    { label: 'any spoken read', typed: false },
    { label: 'any typed script', typed: true },
  ]
    .filter(({ typed }) => !rows.some((r) => r.output === 'model' && (r.memo === null) === typed))
    .map(({ label }) => label);

export function summarize(
  rows: ScoredRow[],
  reads: ReadInfo[],
  memos: MemoInfo[],
  whisper: { version: string; package: string },
  contextSize: number | undefined,
): string {
  const pick = (want: Partial<Row>, scripts?: number[]) =>
    rows.filter(
      (r) =>
        Object.entries(want).every(([k, v]) => r[k as keyof Row] === v) &&
        (!scripts || scripts.includes(r.script)),
    );
  const spoken = rows.filter((r) => r.memo !== null);
  const typed = rows.filter((r) => r.memo === null);
  const expectedReads = memos.reduce((n, m) => n + m.scripts.length, 0);

  const missing = missingReads(reads, memos);

  const voice = memos.flatMap((m) =>
    ENGINES.map((engine) => {
      const set = pick({ memo: m.label, engine, dictionary: 'empty', output: 'transcript' });
      return [m.label, engine, wer(set), listed(set, 'missing')];
    }),
  );

  const cleaned = memos.flatMap((m) =>
    ENGINES.map((engine) => {
      const base = { memo: m.label, engine, dictionary: 'empty' as const };
      const app = pick({ ...base, output: 'app' });
      const model = pick({ ...base, output: 'model' });
      const replied = answered(app, model);
      return [
        m.label,
        engine,
        `${app.length - replied.length}/${app.length}`,
        wer(answered(pick({ ...base, output: 'uncleaned' }), model)),
        wer(model),
        wer(replied),
        `${replied.filter((r) => r.skipped).length}/${replied.length}`,
        listed(app, 'retracted'),
        listed(app, 'missing'),
      ];
    }),
  );

  const typedRows = typed
    .filter((r) => r.output === 'app')
    .map((app) => {
      const model = typed.find(
        (r) => r.output === 'model' && r.script === app.script && r.dictionary === app.dictionary,
      );
      return [
        app.script,
        app.dictionary,
        model ? `${model.edits}/${model.words}` : '-',
        `${app.edits}/${app.words}`,
        app.skipped ? `${model ? 'discarded' : 'no reply'}: ${app.skipped}` : 'kept',
        model ? listed([model], 'retracted') : '-',
        model ? listed([model], 'missing') : '-',
      ];
    });

  // A comparison over different sets of reads ranks nothing, so one missing read withholds it.
  const compared = (labels: MemoInfo[], scripts: number[], head: string[]) => {
    const gaps = missingReads(
      reads,
      labels.map((m) => ({ ...m, scripts })),
    );
    if (gaps.length > 0) return `Withheld: missing ${gaps.join('; ')}.`;
    return table(head, compare(labels, scripts));
  };
  const compare = (labels: MemoInfo[], scripts: number[]) =>
    ENGINES.flatMap((engine) =>
      labels.map((m) => {
        const base = { memo: m.label, engine, dictionary: 'empty' as const };
        const heard = pick({ ...base, output: 'transcript' }, scripts);
        return [engine, m.label, wer(heard), wer(pick({ ...base, output: 'app' }, scripts))];
      }),
    );
  const quiet = memos.filter((m) => m.setup === 'quiet');
  const withHeadphones = memos.filter((m) => m.headphones);
  const shared = (set: MemoInfo[]) =>
    set[0]?.scripts.filter((id) => set.every((m) => m.scripts.includes(id))) ?? [];

  const dictionary = ENGINES.flatMap((engine) =>
    (['empty', 'names'] as const).map((words) => {
      const heard = spoken.filter(
        (r) => r.engine === engine && r.dictionary === words && r.output === 'transcript',
      );
      const app = spoken.filter(
        (r) => r.engine === engine && r.dictionary === words && r.output === 'app',
      );
      const accented = (set: ScoredRow[]) =>
        set.reduce((n, r) => n + (r.text.normalize('NFC').match(/Siobhán/g)?.length ?? 0), 0);
      return [
        engine,
        words,
        wer(heard),
        listed(heard, 'missing'),
        wer(app),
        accented(heard),
        accented(app),
      ];
    }),
  );

  const detail = reads.flatMap((read) =>
    ENGINES.map((engine) => {
      const of = (output: Row['output']) =>
        pick({
          memo: read.memo,
          script: read.script,
          engine,
          dictionary: 'empty',
          output,
        })[0];
      const app = of('app');
      return [
        `${read.memo}, ${read.script}`,
        engine,
        of('transcript')?.text ?? '-',
        of('model')?.text.replace(/\s+/g, ' ') ?? '-',
        app?.skipped ? (of('model') ? 'discarded' : 'no reply') : 'kept',
      ];
    }),
  );

  return `# Voice samples: OpenWhispr iPhone voice to text, with and without cleanup

${reads.length} of ${expectedReads} reads, replayed on a Mac through the app's own transcription and cleanup code. Language set to English. WER is word edits over expected words; case, punctuation, accents and digits against number words do not count.

## Reads

${table(
  [
    'Memo',
    'Script',
    'Seconds',
    'Script words heard',
    'Takes',
    'Partial attempts left out',
    'Words missing at the edges',
    'Words no model heard',
  ],
  reads.map((r) => [
    r.memo,
    r.script,
    r.seconds.toFixed(1),
    `${Math.round(100 * r.match)}%`,
    r.takes,
    r.partial,
    r.missingEdges,
    r.unheard.join(', ') || 'none',
  ]),
)}

Missing reads: ${missing.join('; ') || 'none'}. A word no model heard may be a misread rather than a model error.

## Voice to text alone, empty dictionary

${table(['Memo', 'Model', 'WER against the script', 'Names, numbers and "not" lost'], voice)}

## With cleanup, empty dictionary

All three WER columns compare with the expected cleaned text, over the reads Apple's model answered. "Model reply" is what it wrote. "App result" is what the app would give you: it keeps the transcript when the reply changes a word. The last two columns cover every read.

Apple's model reported a context of ${contextSize ?? 'unknown'} tokens. The app refuses on-device cleanup for text that does not fit in it.
${cleanupGaps(rows)
  .map((gap) => `\nCleanup incomplete: Apple's model gave no reply for ${gap}.\n`)
  .join('')}
${table(
  [
    'Memo',
    'Model',
    'No reply',
    'Not cleaned',
    'Model reply',
    'App result',
    'Replies discarded',
    'Retracted words left in',
    'Lost from app result',
  ],
  cleaned,
)}

## Cleanup of the typed scripts

Cleanup alone, with no speech recognition errors. Edits are against the expected cleaned text.

${table(
  [
    'Script',
    'Dictionary',
    'Model reply edits',
    'App result edits',
    'App decision',
    'Retracted left in reply',
    'Lost from reply',
  ],
  typedRows,
)}

## Headphones, quiet room, scripts ${shared(quiet).join(', ')}

Voice to text WER compares with the script; app result WER compares with the expected cleaned text.

${compared(quiet, shared(quiet), ['Model', 'Memo', 'Voice to text WER', 'App result WER'])}

## Background noise, with headphones, scripts ${shared(withHeadphones).join(', ')}

${compared(withHeadphones, shared(withHeadphones), [
  'Model',
  'Memo',
  'Voice to text WER',
  'App result WER',
])}

## Dictionary: empty against the four names

All memos. Only Whisper takes the dictionary while transcribing; both Parakeet models use it in cleanup only.

${
  missing.length > 0
    ? `Withheld: missing ${missing.join('; ')}.`
    : table(
        [
          'Model',
          'Dictionary',
          'Voice to text WER',
          'Lost',
          'App result WER',
          'Siobhán with its accent, transcripts',
          'Siobhán with its accent, app results',
        ],
        dictionary,
      )
}

## Each read, empty dictionary

${table(['Read', 'Model', 'Heard', 'Model reply', 'App'], detail)}

## What this cannot show

- This ran on a Mac, not an iPhone: nothing about speed, battery, microphone capture or text insertion.
- Whisper base ran in whisper.cpp ${whisper.version}, built on the Mac from the sources in whisper.rn ${whisper.package}, the app's package: CPU, greedy decoding, 4 threads.
- Apple's model words its replies differently from run to run, and this is one run.
- One speaker and one recording of each setup: small differences are not meaningful.
`;
}
