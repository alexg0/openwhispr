import { AppGroupStorage } from '../index';

jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
jest.mock('expo', () => {
  const native = {
    cancelTake: jest.fn(),
    classifyTakeCloud: jest.fn(() => 'pending'),
    recordTakeVerdict: jest.fn(() => null),
  };
  return {
    EventEmitter: class {},
    requireNativeModule: () => native,
    __native: native,
  };
});

const { __native: native } = jest.requireMock('expo');

beforeEach(() => jest.clearAllMocks());

it('cancels the exact take through the native authority', () => {
  AppGroupStorage.takeAuthority.cancel('take-42');
  expect(native.cancelTake).toHaveBeenCalledWith('take-42');
});

it('reads the native classification for the exact attempt', () => {
  expect(AppGroupStorage.takeAuthority.classifyCloud('take-42', 1)).toBe('pending');
  expect(native.classifyTakeCloud).toHaveBeenCalledWith('take-42', 1);
});

it('submits a success with its complete payload and identity', () => {
  AppGroupStorage.takeAuthority.recordVerdict('take-42', 1, {
    kind: 'success',
    payload: '{"text":"Hello","original":"hello"}',
  });
  expect(native.recordTakeVerdict).toHaveBeenCalledWith(
    'take-42',
    1,
    'success',
    '{"text":"Hello","original":"hello"}',
  );
});

it('submits silence without inventing a payload', () => {
  AppGroupStorage.takeAuthority.recordVerdict('take-42', 0, { kind: 'silence' });
  expect(native.recordTakeVerdict).toHaveBeenCalledWith('take-42', 0, 'silence', null);
});
