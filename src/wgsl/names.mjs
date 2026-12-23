/**
 * WGSL's own words, and short names that are none of them. From wgslim 0.2.0 (https://github.com/krzysztofkaim/wgslim), by the same author,
 * kept here as code of code.red's own: the compiler has no dependencies.
 */
const words = (list) => list.trim().split(/\s+/);

/** Section 16.1 of the specification. */
export const KEYWORDS = new Set(
  words(`alias break case const const_assert continue continuing default diagnostic discard else
    enable false fn for if let loop override requires return struct switch true var while`),
);

/** Section 16.2: not usable as names either. */
const RESERVED = new Set(
  words(`NULL Self abstract active alignas alignof as asm asm_fragment async attribute auto await
    become cast catch class co_await co_return co_yield coherent column_major common compile
    compile_fragment concept const_cast consteval constexpr constinit crate debugger decltype delete
    demote demote_to_helper do dynamic_cast enum explicit export extends extern external fallthrough
    filter final finally friend from fxgroup get goto groupshared highp impl implements import inline
    instanceof interface layout lowp macro macro_rules match mediump meta mod module move mut mutable
    namespace new nil noexcept noinline nointerpolation non_coherent noncoherent noperspective null
    nullptr of operator package packoffset partition pass patch pixelfragment precise precision
    premerge priv protected pub public readonly ref regardless register reinterpret_cast require
    resource restrict self set shared sizeof smooth snorm static static_assert static_cast std
    subroutine super target template this thread_local throw trait try type typedef typeid typename
    typeof union unless unorm unsafe unsized use using varying virtual volatile wgsl where with
    writeonly yield`),
);

const PREDECLARED = new Set(
  words(`array atomic bool f16 f32 i32 u32 ptr sampler sampler_comparison binding_array
    abs acos acosh all any arrayLength asin asinh atan atan2 atanh bitcast ceil clamp cos cosh
    countLeadingZeros countOneBits countTrailingZeros cross degrees determinant distance dot
    dot4I8Packed dot4U8Packed exp exp2 extractBits faceForward firstLeadingBit firstTrailingBit floor
    fma fract frexp insertBits inverse inverseSqrt ldexp length log log2 max min mix modf normalize
    pow quantizeToF16 radians reflect refract reverseBits round saturate select sign sin sinh
    smoothstep sqrt step storageBarrier tan tanh transpose trunc workgroupBarrier
    workgroupUniformLoad`),
);
const PREDECLARED_FAMILY = new RegExp(
  `^(?:${[
    'vec[234][fhiu]?',
    'mat[234]x[234][fh]?',
    'texture_(?:1d|[23]d|2d_array|cube|cube_array|multisampled_2d|external)',
    'texture_depth_(?:2d|2d_array|cube|cube_array|multisampled_2d)',
    'texture_storage_(?:[123]d|2d_array)',
    'texture(?:Dimensions|Load|Store|Barrier|Gather|GatherCompare|Num(?:Layers|Levels|Samples))',
    'textureSample(?:Bias|Compare|CompareLevel|Grad|Level|BaseClampToEdge)?',
    'atomic(?:Load|Store|Add|Sub|Max|Min|And|Or|Xor|Exchange|CompareExchangeWeak)',
    'subgroup(?:(?:Exclusive|Inclusive)?(?:Add|Mul)|All|Any|And|Or|Xor|Max|Min|Elect|Ballot)',
    'subgroup(?:Broadcast(?:First)?|Shuffle(?:Down|Up|Xor)?)',
    'quad(?:Broadcast|Swap(?:Diagonal|X|Y))',
    '(?:un)?pack(?:4x8[su]norm|2x16(?:[su]norm|float)|4x[IU]8)|pack4x[IU]8Clamp',
    '(?:dpdx|dpdy|fwidth)(?:Coarse|Fine)?',
    '(?:r|rg|rgba)(?:(?:8|16)[su]norm|(?:8|16|32)[su]int|(?:16|32)float)', // texel formats
    'bgra8unorm|rgb10a2u(?:norm|int)|rg11b10ufloat',
  ].join('|')})$`,
);

/** Address spaces and access modes: they mean something in a template list, and nowhere else. */
export const ENUMERANTS = new Set(
  words(`function immediate private push_constant storage uniform workgroup read read_write write`),
);

/**
 * Whether WGSL itself declares this name. Only used to notice names that come from elsewhere, so a
 * builtin newer than this list costs some compression and never correctness.
 */
export function isPredeclared(name) {
  return PREDECLARED.has(name) || PREDECLARED_FAMILY.test(name);
}

/** The letters of minified WGSL, commonest first: names made of them cost a compressor less. */
const FIRST = 'ertaiounclsvfpgdmbxwykhzSBFLPMTjVDAqCIRGHXUNOWEYQKZJ';
const REST = `${FIRST}0123456789`;

/** e, r, … J, ee, re, … without the words WGSL keeps to itself. */
export function* shortNames() {
  for (let length = 1; ; length++) {
    const count = FIRST.length * REST.length ** (length - 1);
    for (let n = 0; n < count; n++) {
      let rest = Math.floor(n / FIRST.length);
      let name = FIRST[n % FIRST.length] ;
      for (let i = 1; i < length; i++) {
        name += REST[rest % REST.length];
        rest = Math.floor(rest / REST.length);
      }
      if (!KEYWORDS.has(name) && !RESERVED.has(name)) yield name;
    }
  }
}
