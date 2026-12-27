/** Closed vocabulary, in wire order. Both ends check their literal tables against these tuples. */
export type PageOperations = ['opening', 'coordinator', 'worker', 'message', 'upload', 'search', 'reconnect'];
export type PageOperation = PageOperations[number];
export type PageErrors = [
  'Error',
  'TypeError',
  'RangeError',
  'SyntaxError',
  'ReferenceError',
  'URIError',
  'DOMException',
];
export type PageSample = [
  operation: PageOperation,
  /** Elapsed since the start, at dispatch. No device wall clock. */
  ageMs: number,
  totalMs: number,
  road: number,
  draw: number,
  receive: number,
  handle: number,
  save: number,
  device: number,
  gzip: number,
];
export type PageReading =
  | PageSample
  | ['route', template: string, count: number]
  | ['error', kind: PageErrors[number], functionHash: number, count: number]
  | ['event' | 'longtask', count: number, sumMs: number, maxMs: number];
export type PagePerformance = PageReading[];
