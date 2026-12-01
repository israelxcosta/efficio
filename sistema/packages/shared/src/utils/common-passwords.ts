// Passwords that pass the length rule (10+ with letters and numbers) but sit at the top of the leaked
// lists (security audit 30/11/2026, A3; OWASP ASVS 5.0 6.2.4, NIST SP 800-63B 3.1.1.2). Two checks:
// a common word plus only digits ("senha123456", "password2026", "123efficio"), and keyboard or
// counting patterns ("1q2w3e4r5t", "qwerty12345", "a1b2c3d4e5"). Small on purpose: no download, works
// in the browser and in the API.

/** Words people pair with digits to "meet the rule" (pt-BR and English; compared without accents). */
const COMMON_WORDS = [
  'password', 'passw0rd', 'senha', 'minhasenha', 'novasenha', 'mudar', 'mudarsenha', 'trocar', 'trocarsenha',
  'qwerty', 'qwertyuiop', 'asdf', 'asdfgh', 'asdfghjkl', 'zxcvbn', 'zxcvbnm', 'abc', 'abcd', 'abcde', 'abcdef',
  'abcdefg', 'abcdefgh', 'admin', 'administrador', 'root', 'user', 'usuario', 'login', 'teste', 'test', 'default',
  'welcome', 'bemvindo', 'iloveyou', 'teamo', 'letmein', 'master', 'dragon', 'monkey', 'football', 'futebol',
  'brasil', 'brazil', 'flamengo', 'corinthians', 'palmeiras', 'saopaulo', 'santos', 'vasco', 'gremio',
  'internacional', 'cruzeiro', 'botafogo', 'fluminense', 'jesus', 'deus', 'amor', 'familia', 'efficio',
  'effinance', 'contabilidade', 'escritorio', 'empresa', 'financeiro', 'sistema', 'acesso',
];

/** Keyboard walks and counting patterns that "have letters and numbers". */
const PATTERNS = [
  '1q2w3e4r', '1q2w3e4r5t', '1q2w3e4r5t6y', 'q1w2e3r4', 'q1w2e3r4t5', 'q1w2e3r4t5y6', '1qaz2wsx', '1qaz2wsx3edc',
  'zaq12wsx', 'zaq1xsw2', 'qazwsx123', 'qwe123', 'qwe123qwe', 'qwe123qwe123', 'asd123', 'asd123asd', 'zxc123',
  'a1b2c3d4', 'a1b2c3d4e5', 'a1b2c3d4e5f6', 'abc123abc', 'abc123abc123', '123abc', '123abc123', '1234qwer',
  '1234asdf', '1234abcd', 'qwer1234', 'asdf1234', 'abcd1234', 'aa123456', 'abc123456', '123456abc', '1a2b3c4d5e',
];

const normalize = (value: string) =>
  value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

const WORDS = new Set(COMMON_WORDS);

const strip = (value: string) => value.replace(/^\d+|\d+$/g, '');
const PATTERN_CORES = new Set(PATTERNS.map(strip));

/** "123456789", "987654", "1111111": counting up or down by one, or one digit repeated. */
const isTrivialDigits = (digits: string) => {
  if (digits.length < 4) return false;
  const steps = new Set<number>();
  for (let i = 1; i < digits.length; i++) steps.add((Number(digits[i]) - Number(digits[i - 1]) + 10) % 10);
  return steps.size === 1 && (steps.has(0) || steps.has(1) || steps.has(9));
};

/** True when the password is a common word plus digits, or a well-known keyboard/counting pattern. */
export function isCommonPassword(password: string): boolean {
  const v = normalize(password);
  if (!v) return false;
  if (new Set(v).size <= 3) return true; // "aaaaaaaaa1", "ababab1212"
  // word + digits ("senha123456") or digits + word ("123456senha"), the word repeated or not.
  const m = /^(\d*)([a-z]+)(\d*)$/.exec(v);
  if (m && (m[1] || m[3])) {
    const word = m[2]!;
    for (const w of WORDS) {
      if (word.length % w.length === 0 && w.repeat(word.length / w.length) === word) return true;
    }
    // One to three letters around a counting run ("a123456789", "xyz9876543").
    if (word.length <= 3 && isTrivialDigits(`${m[1]}${m[3]}`)) return true;
  }
  // Keyboard walks, alone or with digits before/after ("1q2w3e4r5t2026", "2026qwer1234").
  return PATTERN_CORES.has(strip(v));
}

export const COMMON_PASSWORD_MESSAGE = 'Essa senha é muito comum. Escolha outra, mais difícil de adivinhar.';
