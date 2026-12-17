// ADR 0012, decision 19: a native executable for this machine, identified from its bytes without running it. A script launcher,
// a library or another architecture is not one.
const ELF_MACHINE = Object.freeze({ x64: 62, arm64: 183 });
const MACHO_CPU = Object.freeze({ x64: 0x01000007, arm64: 0x0100000c });
const ELF64_HEADER = 64, ELFCLASS64 = 2, ELF_EXECUTABLE = 2, ELF_SHARED_OR_PIE = 3;
const MACHO64_HEADER = 32, MH_MAGIC_64 = 0xfeedfacf, MH_EXECUTE = 2, FAT_MAGIC = 0xcafebabe, FAT_ENTRY = 20;

function elf(bytes, arch) {
  if (bytes.length < ELF64_HEADER || bytes[0] !== 0x7f || bytes.toString('latin1', 1, 4) !== 'ELF' || bytes[4] !== ELFCLASS64 || bytes[5] !== 1) return false;
  const type = bytes.readUInt16LE(16);
  // ET_DYN is also a shared library; the owner's pinned hash, not this check, is what identifies the binary.
  return (type === ELF_EXECUTABLE || type === ELF_SHARED_OR_PIE) && bytes.readUInt16LE(18) === ELF_MACHINE[arch];
}

const thinMachO = (bytes, at, arch) => bytes.length >= at + MACHO64_HEADER && bytes.readUInt32LE(at) === MH_MAGIC_64
  && bytes.readUInt32LE(at + 4) === MACHO_CPU[arch] && bytes.readUInt32LE(at + 12) === MH_EXECUTE;

// A universal binary lists its slices; the one for this machine must lie inside the file and be an executable for it.
// A 64-bit universal header (0xcafebabf) is not accepted.
function universal(bytes, arch) {
  if (bytes.length < 8 || bytes.readUInt32BE(0) !== FAT_MAGIC) return false;
  const slices = bytes.readUInt32BE(4);
  if (slices < 1 || bytes.length < 8 + FAT_ENTRY * slices) return false;
  for (let i = 0; i < slices; i += 1) {
    const entry = 8 + FAT_ENTRY * i, offset = bytes.readUInt32BE(entry + 8), size = bytes.readUInt32BE(entry + 12);
    if (bytes.readUInt32BE(entry) !== MACHO_CPU[arch]) continue;
    return size >= MACHO64_HEADER && offset + size <= bytes.length && thinMachO(bytes, offset, arch);
  }
  return false;
}

export function nativeExecutable(bytes, { platform = process.platform, arch = process.arch } = {}) {
  if (platform === 'linux') return elf(bytes, arch);
  if (platform === 'darwin') return thinMachO(bytes, 0, arch) || universal(bytes, arch);
  return false;
}
