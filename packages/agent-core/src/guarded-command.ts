/**
 * Guarded 模式的危险命令识别（照 ZCode `dangerous-command-approval` 的
 * 规则目录与「未命中/unsupported 沿 YOLO 基础策略」口径）。
 *
 * ZCode 的 guarded = YOLO 基础策略 + 明确危险命令单次批准，而不是
 * 「所有命令都询问」。Vela 没有完整 Shell AST 解析器，这里只做有限文法
 * 的保守识别：可靠命中已知危险模式才返回 true；解析不了的结构返回 false
 * （沿 YOLO 放行，不伪造命中）。
 */

interface Segment {
  words: string[];
  glob: boolean;
}

/** 把命令行按顶层 ; && || | 换行切成命令段，并剥离引号与常见 wrapper。 */
function parseSegments(command: string): Segment[] {
  const segments: Segment[] = [];
  let words: string[] = [];
  let word = "";
  let hasWord = false;
  let quoted = false;
  let segmentGlob = false;
  const pushWord = () => {
    if (!hasWord) return;
    words.push(word);
    word = "";
    hasWord = false;
    quoted = false;
  };
  const pushSegment = () => {
    pushWord();
    if (words.length > 0) {
      // 去掉前置环境变量赋值与 env/time/sudo wrapper（ZCode wrapper 白名单）。
      while (words.length > 0) {
        const head = words[0]!;
        const base = baseCommand(head);
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(head)) {
          words.shift();
          continue;
        }
        if (base === "env" || base === "sudo") {
          words.shift();
          while (words[0]?.startsWith("-")) words.shift();
          continue;
        }
        if (base === "time") {
          words.shift();
          while (words[0]?.startsWith("-")) {
            const option = words.shift()!;
            if (option === "-o" || option === "--output") words.shift();
          }
          continue;
        }
        break;
      }
      if (words.length > 0) segments.push({ words, glob: segmentGlob });
    }
    words = [];
    segmentGlob = false;
  };

  for (let index = 0; index < command.length; index += 1) {
    const char = command[index]!;
    if (char === "'") {
      hasWord = true;
      quoted = true;
      index += 1;
      while (index < command.length && command[index] !== "'") {
        word += command[index]!;
        index += 1;
      }
      continue;
    }
    if (char === '"') {
      hasWord = true;
      quoted = true;
      index += 1;
      while (index < command.length && command[index] !== '"') {
        if (command[index] === "\\" && index + 1 < command.length) index += 1;
        word += command[index]!;
        index += 1;
      }
      continue;
    }
    if (char === "\\" && index + 1 < command.length) {
      hasWord = true;
      index += 1;
      word += command[index]!;
      continue;
    }
    if (!quoted && "*?[]".includes(char)) segmentGlob = true;
    if (char === " " || char === "\t" || char === "\r") {
      pushWord();
      continue;
    }
    if (char === "\n" || char === ";") {
      pushSegment();
      continue;
    }
    if (char === "&" || char === "|") {
      pushSegment();
      if ((char === "&" || char === "|") && command[index + 1] === char) index += 1;
      continue;
    }
    if (char === "(" || char === ")") {
      // 子 shell / 命令替换不当作已知命中，整段丢弃以避免误报或漏报。
      return [];
    }
    hasWord = true;
    word += char;
  }
  pushSegment();
  return segments;
}

function baseCommand(word: string): string {
  const normalized = word.replace(/\\/g, "/");
  const base = normalized.slice(normalized.lastIndexOf("/") + 1).toLowerCase();
  return base.replace(/\.exe$/, "");
}

function isHelpOrVersion(args: readonly string[]): boolean {
  return args.length === 1 && /^(--help|-h|--version|-v)$/.test(args[0]!);
}

function hasShortFlag(args: readonly string[], letters: string): boolean {
  return args.some((arg) => arg.startsWith("-") && !arg.startsWith("--") && [...letters].some((letter) => arg.includes(letter)));
}

function gitCommand(args: readonly string[]): { subcommand: string; rest: string[] } | null {
  // Git 前置参数：-C/-c 取值，其余已知开关跳过，未知选项保守放弃识别。
  let index = 0;
  while (index < args.length) {
    const arg = args[index]!;
    if (!arg.startsWith("-")) break;
    if (arg === "-C" || arg === "-c" || arg === "--git-dir" || arg === "--work-tree" || arg === "--exec-path") {
      index += 2;
      continue;
    }
    if (/^-(?:C|c|p|P)$/.test(arg) || /^--(?:git-dir|work-tree|exec-path|namespace)=/.test(arg) ||
        /^--(?:paginate|no-pager|bare|no-replace-objects|literal-pathspecs|glob-pathspecs|noglob-pathspecs|icase-pathspecs)$/.test(arg)) {
      index += 1;
      continue;
    }
    return null;
  }
  const subcommand = args[index]?.toLowerCase();
  if (!subcommand) return null;
  return { subcommand, rest: args.slice(index + 1) };
}

function isTreeTarget(word: string): boolean {
  return word === "." || word === "./" || word === ":/" || word === ":";
}

function isDangerousSegment(segment: Segment): boolean {
  const [rawCommand, ...args] = segment.words;
  if (!rawCommand) return false;
  const command = baseCommand(rawCommand);

  if (command === "rm") {
    // ZCode remove-critical-path：递归、至少两个目标，或未引用未转义 glob。
    let recursive = false;
    let operands = 0;
    let terminated = false;
    for (const arg of args) {
      if (arg === "--") {
        terminated = true;
        continue;
      }
      if (!terminated && arg.startsWith("-") && arg.length > 1) {
        if (!arg.startsWith("--") && /[rR]/.test(arg)) recursive = true;
        continue;
      }
      operands += 1;
    }
    return recursive || operands >= 2 || segment.glob;
  }
  if (command === "dd" || command === "umount" || command === "mkfs" || command.startsWith("mkfs.")) {
    return !isHelpOrVersion(args);
  }
  if (command === "mount") {
    return args.length > 0 && !isHelpOrVersion(args);
  }
  if (command === "git") {
    const parsed = gitCommand(args);
    if (!parsed) return false;
    const { subcommand, rest } = parsed;
    const dryRun = hasShortFlag(rest, "n") || rest.includes("--dry-run");
    if (subcommand === "reset") return rest.includes("--hard");
    if (subcommand === "clean") {
      const force = hasShortFlag(rest, "f") || rest.includes("--force");
      return force && !dryRun;
    }
    if (subcommand === "push") {
      const force = rest.some((arg) =>
        arg === "-f" ||
        arg.startsWith("--force") ||
        arg === "--mirror" ||
        arg.startsWith("+") ||
        /^\+.+:/.test(arg)
      );
      return force && !dryRun;
    }
    if (subcommand === "checkout") {
      const force = hasShortFlag(rest, "f") || rest.includes("--force");
      if (force) return true;
      return rest.some(isTreeTarget);
    }
    if (subcommand === "restore") {
      if (rest.includes("--staged") || rest.includes("-S")) return false;
      return rest.some(isTreeTarget);
    }
    if (subcommand === "stash") {
      return rest[0]?.toLowerCase() === "clear";
    }
    if (subcommand === "worktree") {
      return rest[0]?.toLowerCase() === "remove" &&
        (hasShortFlag(rest.slice(1), "f") || rest.includes("--force"));
    }
    return false;
  }
  if (command === "rsync") {
    const dryRun = hasShortFlag(args, "n") || args.includes("--dry-run");
    const removes = args.some((arg) =>
      arg === "--del" ||
      arg === "--delete" ||
      arg === "--delete-before" ||
      arg === "--delete-during" ||
      arg === "--delete-delay" ||
      arg === "--delete-after" ||
      arg === "--delete-excluded" ||
      arg.startsWith("--delete-")
    );
    return removes && !dryRun;
  }
  if (command === "rd" || command === "rmdir") {
    if (args.length === 1 && args[0] === "/?") return false;
    return args.some((arg) => /^\/[a-z]*s[a-z]*$/i.test(arg));
  }
  if (command === "del" || command === "erase") {
    if (args.length === 0 || (args.length === 1 && args[0] === "/?")) return false;
    return args.some((arg) => !arg.startsWith("/"));
  }
  if (command === "find") {
    return args.includes("-delete");
  }
  if (command === "robocopy") {
    if (args.some((arg) => /^\/l$/i.test(arg))) return false;
    return args.some((arg) => /^\/(mir|purge)$/i.test(arg));
  }
  return false;
}

/** 是否命中 guarded 的危险命令清单；未命中或无法识别一律沿 YOLO 基础策略。 */
export function isDangerousGuardedCommand(command: string): boolean {
  return parseSegments(command).some(isDangerousSegment);
}

/** 从 Bash 工具入参取 command；缺失或非字符串时不当作危险命中。 */
export function readBashCommand(input: unknown): string {
  if (!input || typeof input !== "object" || Array.isArray(input)) return "";
  const command = (input as Record<string, unknown>).command;
  return typeof command === "string" ? command : "";
}