import { zipSync } from "fflate";
import { MAX_UNZIPPED_BYTES } from "squiffy-compiler";

// For tests: a zip with these files and one more, big.bin, whose directory says it unpacks to just
// over MAX_UNZIPPED_BYTES, which it doesn't (#644). fflate (from 0.8.4) refuses a deflated file that
// says it unpacks to more than 1032 times its compressed size, as invalid, before our filter sees
// it, so big.bin is deflated data that doesn't compress, a thousandth of that size.
export function zipThatSaysItsHuge(files: Record<string, Uint8Array> = {}): Uint8Array {
    if ("big.bin" in files) throw new Error("zipThatSaysItsHuge adds its own big.bin");
    const claimed = MAX_UNZIPPED_BYTES + 1024 * 1024;
    const noise = new Uint8Array(Math.ceil(claimed / 1000));
    let x = 12345;
    for (let i = 0; i < noise.length; i++) {
        x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
        noise[i] = x;
    }
    const zip = zipSync({ ...files, "big.bin": [noise, { level: 1 }] });
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    // big.bin's entry in the central directory, the last one, whose uncompressed size is what
    // unzipSync reads
    const entry = zip.findLastIndex((_, i) => i + 4 <= zip.length && view.getUint32(i, true) === 0x02014b50);
    view.setUint32(entry + 24, claimed, true);
    return zip;
}
