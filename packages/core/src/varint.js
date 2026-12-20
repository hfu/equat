/** LEB128 varint writer for non-negative integers up to 2^53 (reading uses pmtiles' readVarint). */
export class ByteWriter {
    buf = new Uint8Array(1024);
    length = 0;
    ensure(n) {
        if (this.length + n <= this.buf.length)
            return;
        let cap = this.buf.length * 2;
        while (cap < this.length + n)
            cap *= 2;
        const next = new Uint8Array(cap);
        next.set(this.buf.subarray(0, this.length));
        this.buf = next;
    }
    varint(n) {
        if (!Number.isSafeInteger(n) || n < 0)
            throw new RangeError(`bad varint: ${n}`);
        this.ensure(10);
        while (n >= 0x80) {
            this.buf[this.length++] = (n % 128) | 0x80;
            n = Math.floor(n / 128);
        }
        this.buf[this.length++] = n;
    }
    bytes() {
        return this.buf.slice(0, this.length);
    }
}
//# sourceMappingURL=varint.js.map