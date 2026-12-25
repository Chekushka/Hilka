/**
 * The rule base. Ordered: the first rule that matches wins.
 *
 * Every message here was written against Skulpt's actual wording, recorded by
 * running the mistakes themselves — Skulpt's text is not CPython's, so a rule
 * written from memory of CPython would never fire. The Ukrainian is data, not
 * interface copy, which is why it lives here rather than in messages/uk.json.
 *
 * Tone: say what happened and what to do next. Do not apologize, do not blame,
 * never use the word "помилка" as a heading.
 */
import {
  definesFunction,
  foreignCharacter,
  indentedWithoutReason,
  lineAt,
  missingColon,
  previousCodeLine,
  shouldBeIndented,
  unclosedDelimiter
} from './source';
import type { Rule } from './types';

function named(message: string): string | null {
  return /name '(.+?)' is not defined/.exec(message)?.[1] ?? null;
}

/** The student read a value with input() somewhere: then text where a number belongs has one likely cause. */
function readsInput(code: string): boolean {
  return /\binput\s*\(/.test(code);
}

const CONVERT_INPUT =
  'Оберни введення у перетворення: int(input()) для цілого числа або float(input()) для дробового.';

/** `unsupported operand type(s) for ** or pow(): 'str' and 'int'` → the sign and both types. */
function operands(message: string): { sign: string; left: string; right: string } | null {
  const match = /unsupported operand type\(s\) for (\S+?)(?: or pow\(\))?: '(.+?)' and '(.+?)'/.exec(message);
  return match && { sign: match[1], left: match[2], right: match[3] };
}

/** `'<' not supported between instances of 'str' and 'int'` → both types. */
function compared(message: string): { left: string; right: string } | null {
  const match = /not supported between instances of '(.+?)' and '(.+?)'/.exec(message);
  return match && { left: match[1], right: match[2] };
}

export const RULES: Rule[] = [
  // Rule #1. The single most common mistake of grade 8: input() returns text,
  // and the first project of the year is arithmetic on it. If this one reaches
  // a student as a traceback, half the class is lost in week one.
  {
    id: 'input-arithmetic',
    type: 'TypeError',
    matches: (error, { code }) =>
      /cannot concatenate 'str' and '(int|float)' objects/.test(error.message) &&
      readsInput(code),
    build: () => ({
      title: 'Тут текст і число разом',
      explanation:
        'input() завжди дає текст, навіть коли ти ввів число. Текст і число не додаються.',
      hint: CONVERT_INPUT
    })
  },
  // The same mistake with every other sign: input() - 1, input() / 2, x += input(), range(input()).
  {
    id: 'input-math',
    type: 'TypeError',
    matches: (error, { code }) => {
      if (!readsInput(code)) return false;
      const pair = operands(error.message);
      return (
        (pair !== null && (pair.left === 'str' || pair.right === 'str')) ||
        /can't multiply sequence by non-int|'str' object cannot be interpreted as an integer/.test(error.message)
      );
    },
    build: () => ({
      title: 'Тут текст замість числа',
      explanation: 'input() завжди дає текст, навіть коли ти ввів число. З текстом Python не рахує.',
      hint: CONVERT_INPUT
    })
  },
  {
    id: 'input-comparison',
    type: 'TypeError',
    matches: (error, { code }) => {
      const pair = compared(error.message);
      return readsInput(code) && pair !== null && (pair.left === 'str') !== (pair.right === 'str');
    },
    build: () => ({
      title: 'Текст і число не порівнюються',
      explanation: 'input() завжди дає текст, навіть коли ти ввів число. Що з них більше, Python сказати не може.',
      hint: CONVERT_INPUT
    })
  },
  // A program that reads more values than the task supplies. Without this rule
  // the student sees the generic fallback for something with a precise cause:
  // input() raises before any arithmetic on its result can fail.
  {
    id: 'input-without-value',
    type: 'EOFError',
    matches: () => true,
    build: () => ({
      title: 'Програма чекає на введення',
      explanation: 'Виклик input() попросив значення, але отримати його не було звідки.',
      hint: 'Перевір, скільки разів ти читаєш input() — можливо, один виклик зайвий.'
    })
  },
  {
    id: 'concatenate-types',
    type: 'TypeError',
    matches: (error) => /cannot concatenate '(.+?)' and '(.+?)' objects/.test(error.message),
    build: (error) => {
      const match = /cannot concatenate '(.+?)' and '(.+?)' objects/.exec(error.message);
      return {
        title: 'Різні типи не складаються',
        explanation: `Python не може додати ${describeType(match?.[1])} і ${describeType(match?.[2])}.`,
        hint: 'Щоб показати їх разом, перетвори число на текст: str(число). Щоб порахувати — перетвори текст на число.'
      };
    }
  },
  {
    id: 'name-not-defined',
    type: 'NameError',
    matches: (error) => named(error.message) !== null,
    build: (error) => ({
      title: `Python не знає, що таке ${named(error.message)}`,
      explanation:
        'Ця назва ще ніде не з’явилася: або змінну не створено вище, або в назві є одруківка.',
      hint: 'Перевір написання — великі й малі літери теж мають значення.'
    })
  },
  {
    id: 'variable-before-value',
    type: 'UnboundLocalError',
    matches: () => true,
    build: (error) => {
      const name = /local variable '(.+?)'/.exec(error.message)?.[1] ?? '';
      return {
        title: `Усередині функції ${name} ще не має значення`,
        explanation:
          'Функція має власні змінні. Якщо вона щось записує у змінну, то не бачить однойменної змінної зовні.',
        hint: 'Передай значення у функцію через дужки, а результат поверни через return.'
      };
    }
  },
  // A Cyrillic «х» or «с» looks exactly like the Latin one, so the student cannot see this mistake at all.
  {
    id: 'syntax-foreign-character',
    type: 'SyntaxError',
    matches: (error, { code }) =>
      /bad token/.test(error.message) && foreignCharacter(lineAt(code, error.line)) !== null,
    build: (error, { code }) => {
      const character = foreignCharacter(lineAt(code, error.line)) ?? '';
      return /[“”„«»‘’]/.test(character)
        ? {
            title: 'Інші лапки',
            explanation: `Python розуміє лише прямі лапки, а тут ${character} — такі ставить текстовий редактор.`,
            hint: 'Зітри їх і набери тут "прямі лапки".'
          }
        : {
            title: `Тут українська літера «${character}»`,
            explanation:
              'Назви й команди пишуться англійськими літерами. Деякі літери виглядають однаково, але для Python вони різні.',
            hint: 'Перемкни клавіатуру на англійську і набери це слово знову. Українською можна писати в лапках.'
          };
    }
  },
  {
    id: 'syntax-uneven-indent',
    type: 'SyntaxError',
    matches: (error) => /unindent does not match/.test(error.message),
    build: () => ({
      title: 'Відступи не збігаються',
      explanation: 'Цей рядок зсунутий не так, як рядки вище, і Python не розуміє, до якого блоку він належить.',
      hint: 'Рядки одного блоку мають однаковий відступ — зазвичай чотири пробіли.'
    })
  },
  // Skulpt says "bad input" for every one of these, so the line itself decides.
  {
    id: 'syntax-missing-colon',
    type: 'SyntaxError',
    matches: (error, { code }) =>
      missingColon(lineAt(code, error.line)) || missingColon(previousCodeLine(code, error.line)),
    build: () => ({
      title: 'Бракує двокрапки',
      explanation: 'Рядки з if, for, while і def закінчуються двокрапкою.',
      hint: 'Постав : у кінці рядка, а наступний рядок зсунь вправо.'
    })
  },
  {
    id: 'syntax-unclosed',
    type: 'SyntaxError',
    matches: (_error, { code }) => unclosedDelimiter(code) !== null,
    build: (_error, { code }) => {
      const kind = unclosedDelimiter(code);
      return {
        title: kind === 'quote' ? 'Не закриті лапки' : 'Не закрита дужка',
        explanation:
          kind === 'quote'
            ? 'Текст починається і закінчується лапками. Одні з них загубилися.'
            : 'Кожна відкрита дужка має бути закрита.',
        hint: 'Порахуй їх зліва направо — кожній відкритій має відповідати закрита.'
      };
    }
  },
  {
    id: 'syntax-missing-indent',
    type: 'SyntaxError',
    matches: (error, { code }) => shouldBeIndented(code, error.line),
    build: () => ({
      title: 'Рядок треба зсунути вправо',
      explanation:
        'Після двокрапки йде блок — усе, що виконується всередині. Python розуміє його за відступом.',
      hint: 'Додай на початку рядка чотири пробіли.'
    })
  },
  {
    id: 'syntax-unexpected-indent',
    type: 'SyntaxError',
    matches: (error, { code }) => indentedWithoutReason(code, error.line),
    build: () => ({
      title: 'Зайвий відступ',
      explanation: 'Цей рядок зсунутий вправо, але вище немає рядка з двокрапкою, до якого він належить.',
      hint: 'Прибери пробіли на початку рядка.'
    })
  },
  {
    id: 'syntax-generic',
    type: 'SyntaxError',
    matches: () => true,
    build: () => ({
      title: 'Python не зрозумів цей рядок',
      explanation: 'Десь тут написано не за правилами мови — найчастіше це дужка, лапки або двокрапка.',
      hint: 'Порівняй рядок із прикладом у завданні.'
    })
  },
  {
    id: 'index-out-of-range',
    type: 'IndexError',
    matches: (error) => /index out of range/.test(error.message),
    build: (error) => ({
      title: 'Такого елемента немає',
      explanation: /string/.test(error.message)
        ? 'Ти звертаєшся до символу, якого в рядку немає.'
        : 'Ти звертаєшся до елемента, якого в списку немає.',
      hint: 'Нумерація починається з 0, тому останній елемент має номер len(...) - 1.'
    })
  },
  {
    id: 'divide-by-zero',
    type: 'ZeroDivisionError',
    matches: () => true,
    build: () => ({
      title: 'Ділення на нуль',
      explanation: 'На нуль ділити не можна — у математики теж.',
      hint: 'Перевір дільник через if, перш ніж ділити.'
    })
  },
  {
    id: 'int-of-text',
    type: 'ValueError',
    matches: (error) => /invalid literal for int|could not convert string to float/.test(error.message),
    build: () => ({
      title: 'Це не схоже на число',
      explanation: 'int() і float() перетворюють на число лише текст, який складається з цифр.',
      hint: 'Якщо число вводить користувач, спробуй try / except ValueError, щоб попросити ще раз.'
    })
  },
  {
    id: 'module-attribute',
    type: 'AttributeError',
    matches: (error) => /module '(.+?)' has no attribute '(.+?)'/.test(error.message),
    build: (error) => {
      const match = /module '(.+?)' has no attribute '(.+?)'/.exec(error.message);
      return {
        title: `У модуля ${match?.[1]} немає команди ${match?.[2]}`,
        explanation: 'Такої назви команди не існує — найчастіше це одруківка.',
        hint: 'Перевір написання команди літера за літерою.'
      };
    }
  },
  {
    id: 'object-attribute',
    type: 'AttributeError',
    matches: (error) => /'(.+?)' object has no attribute '(.+?)'/.test(error.message),
    build: (error) => {
      const match = /'(.+?)' object has no attribute '(.+?)'/.exec(error.message);
      return {
        title: `${describeType(match?.[1])} не вміє ${match?.[2]}`,
        explanation: 'Ця дія існує для інших типів даних, але не для цього.',
        hint: 'Перевір, що саме лежить у змінній — можливо, там не те, що ти очікуєш.'
      };
    }
  },
  {
    id: 'not-callable',
    type: 'TypeError',
    matches: (error) => /object is not callable/.test(error.message),
    build: (error) => ({
      title: 'Це не функція',
      explanation: `Дужки після назви означають виклик функції, а тут ${describeType(
        /'(.+?)' object/.exec(error.message)?.[1]
      )}.`,
      hint: 'Прибери дужки або перевір, чи не збігається назва змінної з назвою функції.'
    })
  },
  {
    id: 'no-len',
    type: 'TypeError',
    matches: (error) => /has no len\(\)/.test(error.message),
    build: () => ({
      title: 'Довжину так не виміряти',
      explanation: 'len() рахує елементи рядка або списку, а в числа елементів немає.',
      hint: 'Якщо треба кількість цифр, спершу перетвори число на текст: len(str(n)).'
    })
  },
  {
    id: 'multiply-by-fraction',
    type: 'TypeError',
    matches: (error) => /can't multiply sequence by non-int of type 'float'/.test(error.message),
    build: () => ({
      title: 'Повторити можна лише ціле число разів',
      explanation: 'Рядок або список множиться на ціле число, а тут воно дробове.',
      hint: 'Якщо це має бути множення чисел, перетвори текст на число: float(...).'
    })
  },
  {
    id: 'multiply-sequence',
    type: 'TypeError',
    matches: (error) => /can't multiply sequence by non-int/.test(error.message),
    build: () => ({
      title: 'Текст на текст не множиться',
      explanation: 'Рядок можна повторити ціле число разів, але не помножити на інший рядок.',
      hint: 'Якщо обидва значення мають бути числами, перетвори їх: int(...).'
    })
  },
  {
    id: 'argument-count',
    type: 'TypeError',
    matches: (error) => /positional argument|(missing|takes) .*argument/.test(error.message),
    build: (error, { code }) => {
      const name = /^(\w+)\(\)/.exec(error.message)?.[1];
      return {
        title: 'Інша кількість аргументів',
        explanation: 'Функція чекає не стільки значень у дужках, скільки ти передав.',
        hint:
          name && !definesFunction(code, name)
            ? `Перевір, що пишуть у дужках після ${name}: кожне значення відокремлюється комою.`
            : 'Подивись на рядок з def — скільки імен у дужках, стільки значень і треба.'
      };
    }
  },
  {
    id: 'unknown-module',
    type: 'ImportError',
    matches: (error) => /No module named/.test(error.message),
    build: (error) => ({
      title: `Модуля ${/No module named (\S+)/.exec(error.message)?.[1] ?? ''} тут немає`,
      explanation: 'У цьому середовищі доступні turtle, math, random і time.',
      hint: 'Перевір назву модуля або обійдись без нього.'
    })
  },
  {
    id: 'key-error',
    type: 'KeyError',
    matches: () => true,
    build: (error) => ({
      title: `У словнику немає ключа «${error.message}»`,
      explanation: 'Звернення d[ключ] працює лише тоді, коли такий ключ у словнику є.',
      hint: 'Перевір ключ через if ключ in d або скористайся d.get(ключ).'
    })
  },
  {
    id: 'unexpected-keyword',
    type: 'TypeError',
    matches: (error) => /unexpected keyword argument/.test(error.message),
    build: (error) => {
      const match = /(\w+)\(\) got an unexpected keyword argument '(.+?)'/.exec(error.message);
      return {
        title: `${match?.[1] ?? 'Ця функція'} не знає слова ${match?.[2] ?? ''}`,
        explanation: 'У дужках є назва зі знаком =, якої ця функція не чекає.',
        hint: 'Перевір написання: наприклад, у print() є sep і end.'
      };
    }
  },
  {
    id: 'unsupported-operands',
    type: 'TypeError',
    matches: (error) => operands(error.message) !== null,
    build: (error) => {
      const { sign, left, right } = operands(error.message)!;
      const none = left === 'NoneType' || right === 'NoneType';
      return {
        title: 'З такими значеннями ця дія не працює',
        explanation: `Біля знака ${sign} стоять ${describeType(left)} і ${describeType(right)}.`,
        hint: none
          ? 'None з’являється, коли функція нічого не повернула. Перевір, чи є в ній return.'
          : 'Щоб рахувати, обидва значення мають бути числами: перетвори текст через int(...) або float(...).'
      };
    }
  },
  {
    id: 'compare-types',
    type: 'TypeError',
    matches: (error) => compared(error.message) !== null,
    build: (error) => {
      const pair = compared(error.message)!;
      return {
        title: 'Різні типи не порівнюються',
        explanation: `Python не знає, що більше: ${describeType(pair.left)} чи ${describeType(pair.right)}.`,
        hint: 'Зроби обидва значення одного типу, наприклад числами: int(...).'
      };
    }
  },
  {
    id: 'number-expected',
    type: 'TypeError',
    matches: (error) => /bad operand type for|a float is required|an integer is required|delay must be/.test(error.message),
    build: () => ({
      title: 'Тут потрібне число',
      explanation: 'Ця команда працює лише з числами, а отримала щось інше.',
      hint: 'Якщо це текст із цифрами, перетвори його: int(...) або float(...).'
    })
  },
  {
    id: 'whole-number-expected',
    type: 'TypeError',
    matches: (error) => /(cannot|can't) be interpreted as an (integer|index)/.test(error.message),
    build: (error) => ({
      title: 'Тут потрібне ціле число',
      explanation: `Ця команда рахує цілими числами, а отримала ${describeType(/'(.+?)' object/.exec(error.message)?.[1])}.`,
      hint: 'Перетвори значення: int(...). Щоб поділити націло, є знак //.'
    })
  },
  {
    id: 'list-plus-other',
    type: 'TypeError',
    matches: (error) => /can only concatenate (list|tuple)/.test(error.message),
    build: () => ({
      title: 'До списку додається лише список',
      explanation: 'Знак + склеює два списки, а тут другий доданок — не список.',
      hint: 'Щоб додати один елемент, скористайся append(...).'
    })
  },
  {
    id: 'not-indexable',
    type: 'TypeError',
    matches: (error) => /does not support indexing/.test(error.message),
    build: (error) => ({
      title: 'Тут немає елементів за номером',
      explanation: `Квадратні дужки беруть елемент рядка, списку або словника, а тут ${describeType(
        /'(.+?)' does not/.exec(error.message)?.[1]
      )}.`,
      hint: 'Перевір, що саме лежить у змінній — можливо, там не те, що ти очікуєш.'
    })
  },
  {
    id: 'not-changeable',
    type: 'TypeError',
    matches: (error) => /does not support item assignment/.test(error.message),
    build: (error) =>
      /'str'/.test(error.message)
        ? {
            title: 'Один символ у рядку не замінити',
            explanation: 'Рядок не змінюється частинами — можна лише створити новий.',
            hint: 'Склади новий рядок із частин або скористайся replace(...).'
          }
        : {
            title: 'Це значення не змінюється частинами',
            explanation: 'Замінити елемент за номером можна в списку або словнику.',
            hint: 'Якщо значення мають змінюватися, збережи їх у списку: [ ].'
          }
  },
  {
    id: 'index-not-integer',
    type: 'TypeError',
    matches: (error) => /indices must be integers/.test(error.message),
    build: () => ({
      title: 'Номер елемента — ціле число',
      explanation: 'У квадратних дужках після списку або рядка стоїть номер елемента, а тут щось інше.',
      hint: 'Якщо номер введено з клавіатури, перетвори його: int(...).'
    })
  },
  {
    id: 'not-iterable',
    type: 'TypeError',
    matches: (error) => /is not iterable/.test(error.message),
    build: (error) => {
      const type = /'(.+?)' object/.exec(error.message)?.[1];
      return {
        title: 'Тут нема чого перебирати',
        explanation: `Перебирати можна рядок, список або range(), а тут ${describeType(type)}.`,
        hint:
          type === 'int'
            ? 'Щоб повторити щось n разів, напиши for i in range(n).'
            : 'Перевір, що саме лежить у змінній — можливо, там не те, що ти очікуєш.'
      };
    }
  },
  {
    id: 'convert-other',
    type: 'TypeError',
    matches: (error) => /(int|float)\(\) argument must be/.test(error.message),
    build: (error) => ({
      title: 'Це не перетворити на число',
      explanation: `${/^(int|float)/.exec(error.message)?.[1] ?? 'int'}() перетворює текст із цифр або інше число, а тут щось інше.`,
      hint: 'Якщо це список, перетворюй його елементи по одному.'
    })
  },
  {
    id: 'join-not-text',
    type: 'TypeError',
    matches: (error) => /sequence item \d+: expected str/.test(error.message),
    build: () => ({
      title: 'join() склеює лише тексти',
      explanation: 'У списку є елемент, який не є текстом.',
      hint: 'Перетвори елементи на текст через str(...), перш ніж склеювати.'
    })
  },
  {
    id: 'text-expected',
    type: 'TypeError',
    matches: (error) => /requires string as left operand|a str instance is required/.test(error.message),
    build: () => ({
      title: 'Тут потрібен текст',
      explanation: 'У тексті можна шукати лише інший текст, а тут стоїть щось інше.',
      hint: 'Візьми значення в лапки або перетвори його: str(...).'
    })
  },
  {
    id: 'unhashable',
    type: 'TypeError',
    matches: (error) => /unhashable type/.test(error.message),
    build: () => ({
      title: 'Список не може бути ключем',
      explanation: 'Ключем словника або елементом множини буває лише те, що не змінюється: число, текст, кортеж.',
      hint: 'Заміни [ ] на ( ) або візьми інше значення за ключ.'
    })
  },
  {
    id: 'unpack-count',
    type: 'ValueError',
    matches: (error) => /values to unpack/.test(error.message),
    build: (_error, { code }) => ({
      title: 'Змінних і значень не порівну',
      explanation: 'Зліва від = стоїть одна кількість змінних, а справа — інша кількість значень.',
      hint: /\.split\s*\(/.test(code)
        ? 'split() ділить рядок за пробілами. Перевір, чи введено стільки слів, скільки змінних.'
        : 'Порахуй їх: на кожну змінну має бути одне значення.'
    })
  },
  {
    id: 'not-found-in',
    type: 'ValueError',
    matches: (error) => /not in list|not in tuple|substring not found/.test(error.message),
    build: () => ({
      title: 'Такого тут немає',
      explanation: 'Ти шукаєш або вилучаєш те, чого в цьому списку чи рядку немає.',
      hint: 'Спершу перевір через if ... in ...'
    })
  },
  {
    id: 'empty-sequence',
    type: 'ValueError',
    matches: (error) => /empty sequence/.test(error.message),
    build: () => ({
      title: 'Список порожній',
      explanation: 'У порожньому списку немає ні найбільшого, ні найменшого елемента.',
      hint: 'Перевір, чи встиг список наповнитися, перш ніж викликати цю команду.'
    })
  },
  {
    id: 'math-domain',
    type: 'ValueError',
    matches: (error) => /math domain error/.test(error.message),
    build: () => ({
      title: 'Для такого числа відповіді немає',
      explanation: 'Математична команда отримала число, з яким не працює, — наприклад, корінь із від’ємного.',
      hint: 'Перевір число через if, перш ніж рахувати.'
    })
  },
  {
    id: 'endless-recursion',
    type: 'RecursionError',
    matches: () => true,
    build: () => ({
      title: 'Функція викликає себе без кінця',
      explanation: 'Кожен виклик починає ще один такий самий, і вони ніколи не закінчуються.',
      hint: 'Додай на початку функції if з return — випадок, коли викликати себе вже не треба.'
    })
  },
  // Not Python's own errors: the browser refusing a string or a list of that size.
  {
    id: 'too-many-decimals',
    type: 'RangeError',
    matches: (error) => /digits/.test(error.message),
    build: () => ({
      title: 'Забагато знаків після крапки',
      explanation: 'Стільки знаків показати не можна — найбільше 100.',
      hint: 'Зазвичай вистачає двох: f"{x:.2f}".'
    })
  },
  {
    id: 'too-big',
    type: 'RangeError',
    matches: () => true,
    build: () => tooBig()
  },
  {
    id: 'too-big',
    type: 'OverflowError',
    matches: () => true,
    build: () => tooBig()
  },
  {
    id: 'too-big',
    type: 'MemoryError',
    matches: () => true,
    build: () => tooBig()
  },
  {
    id: 'no-files',
    type: '*',
    matches: (error) => /File not found/.test(error.message),
    build: () => ({
      title: 'Файлів тут немає',
      explanation: 'Програма працює у браузері й не бачить файлів на комп’ютері.',
      hint: 'Прочитай дані через input() або запиши їх просто в програмі.'
    })
  },
  {
    id: 'assert-failed',
    type: 'AssertionError',
    matches: () => true,
    build: () => ({
      title: 'Умова в assert не виконалася',
      explanation: 'assert зупиняє програму, коли його умова хибна.',
      hint: 'Подивись, які значення стоять у цій умові: виведи їх через print().'
    })
  },
  {
    id: 'exit-called',
    type: 'SystemExit',
    matches: () => true,
    build: () => ({
      title: 'Програму закінчила команда exit()',
      explanation: 'Усе, що написано після неї, не виконується.',
      hint: 'У цьому завданні вона не потрібна: програма закінчиться сама після останнього рядка.'
    })
  },
  // The program's own raise. Last: anything with a known cause is explained by its cause.
  {
    id: 'raised-by-program',
    type: '*',
    matches: (error, { code }) => /^\s*raise\b/.test(lineAt(code, error.line) ?? ''),
    build: () => ({
      title: 'Програму зупинила команда raise',
      explanation: 'Вона сама повідомляє, що далі виконувати не можна.',
      hint: 'Перевір умову перед raise або оброби це через try / except.'
    })
  }
];

function tooBig() {
  return {
    title: 'Вийшло надто велике значення',
    explanation: 'Число, рядок або список виросли більше, ніж може вмістити браузер.',
    hint: 'Перевір, скільки разів виконується цикл і які числа стоять біля * та **.'
  };
}

const TYPE_NAMES: Record<string, string> = {
  str: 'текст',
  int: 'ціле число',
  float: 'дробове число',
  list: 'список',
  dict: 'словник',
  tuple: 'кортеж',
  bool: 'логічне значення',
  NoneType: 'порожнє значення None'
};

function describeType(type: string | undefined): string {
  if (!type) return 'це значення';
  return TYPE_NAMES[type] ?? `значення типу ${type}`;
}
