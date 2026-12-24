// SPDX-License-Identifier: GPL-3.0-or-later
// Reserved words of the export languages (Analyser check A12, name collisions in exported code).

const words = (s: string) => s.trim().split(/\s+/);

const C = `auto break case char const continue default do double else enum extern float for goto if inline int long
  register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while`;

/** Languages that tell upper and lower case apart. */
const CASE_AWARE: Record<string, string[]> = {
  C: words(C),
  'C++': words(`${C} alignas alignof and and_eq asm bitand bitor bool catch class compl concept constexpr const_cast decltype
    delete dynamic_cast explicit export false friend mutable namespace new noexcept not not_eq nullptr operator or or_eq
    private protected public reinterpret_cast requires static_assert static_cast template this thread_local throw true try
    typeid typename using virtual wchar_t xor xor_eq`),
  'C#': words(`abstract as base bool break byte case catch char checked class const continue decimal default delegate do double
    else enum event explicit extern false finally fixed float for foreach goto if implicit in int interface internal is lock
    long namespace new null object operator out override params private protected public readonly ref return sbyte sealed short
    sizeof stackalloc static string struct switch this throw true try typeof uint ulong unchecked unsafe ushort using virtual
    void volatile while`),
  Java: words(`abstract assert boolean break byte case catch char class const continue default do double else enum extends final
    finally float for goto if implements import instanceof int interface long native new package private protected public return
    short static strictfp super switch synchronized this throw throws transient try void volatile while true false null`),
  JavaScript: words(`await break case catch class const continue debugger default delete do else enum export extends false finally
    for function if import in instanceof let new null return static super switch this throw true try typeof var void while with yield`),
  Python: words(`False None True and as assert async await break class continue def del elif else except finally for from global if
    import in is lambda nonlocal not or pass raise return try while with yield`),
  Perl: words(`and cmp continue do else elsif eq exp for foreach ge gt if last le lock lt ne next no or package print q qq qr qw qx
    redo return s sub tr unless until use while xor y`),
  Shell: words('case do done elif else esac fi for function if in select then time until while'),
  Oberon: words(`ARRAY BEGIN BY CASE CONST DIV DO ELSE ELSIF END EXIT FALSE FOR IF IMPORT IN IS LOOP MOD MODULE NIL OF OR POINTER
    PROCEDURE RECORD REPEAT RETURN THEN TO TRUE TYPE UNTIL VAR WHILE WITH`),
};

const CASE_UNAWARE: Record<string, string[]> = {
  Pascal: words(`and array asm begin case const constructor destructor div do downto else end except exports file finalization
    finally for function goto if implementation in inherited initialization inline interface is label library mod nil not object of
    or packed procedure program property raise record repeat set shl shr string then threadvar to try type unit until uses var
    while with xor`),
  PHP: words(`abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty
    enddeclare endfor endforeach endif endswitch endwhile eval exit extends final finally fn for foreach function global goto if
    implements include instanceof insteadof interface isset list match namespace new or print private protected public readonly
    require return static switch throw trait try unset use var while xor yield`),
  BASIC: words(`and as boolean byref byte byval call case class const data date dim do double each else elseif end enum erase error
    exit false for function get gosub goto if in input integer let lib like long loop me mod new next not nothing on option or print
    private public read redim rem resume return select set single static step stop string sub then to true type until wend while with xor`),
};

const byWord = new Map<string, string[]>();
const byLower = new Map<string, string[]>();
const fill = (src: Record<string, string[]>, into: Map<string, string[]>) => {
  for (const [lang, list] of Object.entries(src)) for (const w of list) into.set(w, [...(into.get(w) ?? []), lang]);
};
fill(CASE_AWARE, byWord);
fill(CASE_UNAWARE, byLower);

/** Languages in which `name` is a reserved word. */
export function reservedIn(name: string): string[] {
  return [...(byWord.get(name) ?? []), ...(byLower.get(name.toLowerCase()) ?? [])];
}

/** Names with a fixed meaning in the Executor (desktop: Root.structorizerKeywords). */
export const STRUCTORIZER_WORDS = new Set(['true', 'false', 'and', 'or', 'not', 'xor', 'div', 'mod', 'shl', 'shr', 'Infinity', 'pi']);
