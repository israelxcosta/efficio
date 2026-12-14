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
  // Top of the leaked lists (rockyou, HIBP) and common Brazilian names (audit 13/12/2026, L2).
  'pass', 'secret', 'segredo', 'hello', 'ola', 'sunshine', 'princess', 'princesa', 'shadow', 'superman', 'batman',
  'starwars', 'pokemon', 'whatever', 'freedom', 'charlie', 'michael', 'jordan', 'trustno', 'baseball', 'soccer',
  'estrela', 'anjo', 'flor', 'vida', 'feliz', 'saudade', 'gatinha', 'gatinho', 'linda', 'lindo', 'meuamor',
  'mamae', 'papai', 'gabriel', 'lucas', 'matheus', 'mateus', 'rafael', 'felipe', 'gustavo', 'pedro', 'joao',
  'maria', 'ana', 'carlos', 'paulo', 'jose', 'juliana', 'fernanda', 'amanda', 'bruna', 'camila', 'vitoria',
  'beatriz', 'leticia', 'mariana', 'gabriela', 'larissa', 'daniel', 'bruno', 'thiago', 'rodrigo', 'marcelo',
  'eduardo', 'ricardo', 'fernando', 'leonardo', 'guilherme', 'vinicius', 'andre', 'marcos', 'antonio', 'francisco',
  'mudar', 'trocar', 'senhas', 'mudeasenha', 'primeiroacesso', 'temporaria', 'provisoria', 'empresa', 'cliente',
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
  if (PATTERN_CORES.has(strip(v))) return true;
  // Leetspeak of a common word ("P@ssw0rd2024", "Pa$$w0rd123", "S3nh@2026"): digits around it are dropped,
  // the symbols and digits inside it read as letters (audit 13/12/2026, L2).
  const core = deLeet(password);
  return core.length > 0 && isWordRepeated(core);
}

const LEET: Record<string, string> = { '@': 'a', '4': 'a', '$': 's', '5': 's', '0': 'o', '1': 'i', '!': 'i', '3': 'e', '7': 't' };

/** The word inside a leetspeak password: lowercased, digits and symbols at the edges dropped ("@" and "$"
 * kept, they read as letters), the rest read as letters. */
const deLeet = (password: string) =>
  password
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z@$]+$/, '')
    .replace(/^[^a-z@$]+/, '')
    .replace(/[@$!0-9]/g, (ch) => LEET[ch] ?? '')
    .replace(/[^a-z]/g, '');

const isWordRepeated = (word: string) => {
  for (const w of WORDS) {
    if (word.length % w.length === 0 && w.repeat(word.length / w.length) === word) return true;
  }
  return false;
};

export const COMMON_PASSWORD_MESSAGE = 'Essa senha é muito comum. Escolha outra, mais difícil de adivinhar.';
