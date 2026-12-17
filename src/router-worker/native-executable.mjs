// ADR 0012, decision 19: a native executable for this machine, identified from its bytes without running it. A script launcher,
// a library or another architecture is not one.
const ELF_MACHINE = Object.freeze({ x64: 62, arm64: 183 });
const MACHO_CPU = Object.freeze({ x64: 0x01000007, arm64: 0x0100000c });
const ELF_EXECUTABLE = 2, ELF_SHARED_OR_PIE = 3, MH_MAGIC_64 = 0xfeedfacf, MH_EXECUTE = 2, FAT_MAGIC = 0xcafebabe;

function elf(bytes, arch) {
  if (bytes.length < 20 || bytes[0] !== 0x7f || bytes.toString('latin1', 1, 4) !== 'ELF' || bytes[5] !== 1) return false;
  const type = bytes.readUInt16LE(16);
  return (type === ELF_EXECUTABLE || type === ELF_SHARED_OR_PIE) && bytes.readUInt16LE(18) === ELF_MACHINE[arch];
}

const thinMachO = (bytes, at, arch) => bytes.length >= at + 16 && bytes.readUInt32LE(at) === MH_MAGIC_64
  && bytes.readUInt32LE(at + 4) === MACHO_CPU[arch] && bytes.readUInt32LE(at + 12) === MH_EXECUTE;

// A universal binary lists its slices; the one for this machine must itself be an executable for it.
function universal(bytes, arch) {
  if (bytes.length < 8 || bytes.readUInt32BE(0) !== FAT_MAGIC) return false;
  const slices = bytes.readUInt32BE(4);
  if (slices < 1 || bytes.length < 8 + 20 * slices) return false;
  for (let i = 0; i < slices; i += 1) {
    const entry = 8 + 20 * i;
    if (bytes.readUInt32BE(entry) === MACHO_CPU[arch]) return thinMachO(bytes, bytes.readUInt32BE(entry + 8), arch);
  }
  return false;
}

export function nativeExecutable(bytes, { platform = process.platform, arch = process.arch } = {}) {
  if (platform === 'linux') return elf(bytes, arch);
  if (platform === 'darwin') return thinMachO(bytes, 0, arch) || universal(bytes, arch);
  return false;
}
