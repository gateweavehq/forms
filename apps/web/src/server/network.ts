/**
 * The network a request came from, for a short-lived counter's key. IPv6 is reduced to its
 * first 64 bits, the network a provider usually gives one place. The value is the counter's key
 * and nothing more.
 */
export function networkOf(address: string | null): string | undefined {
	if (!address) return undefined;
	const trimmed = address.trim().toLowerCase();
	const v4 = ipv4Parts(trimmed);
	if (v4) return v4.join(".");
	const groups = ipv6Groups(trimmed);
	if (!groups) return undefined;
	const [zero, one, two, three, four, five, six, seven] = groups;
	if (
		zero === 0 &&
		one === 0 &&
		two === 0 &&
		three === 0 &&
		four === 0 &&
		five === 0xffff &&
		six !== undefined &&
		seven !== undefined
	)
		return `${six >> 8}.${six & 255}.${seven >> 8}.${seven & 255}`;
	return groups
		.slice(0, 4)
		.map((group) => group.toString(16))
		.join(":");
}

function ipv4Parts(address: string): number[] | undefined {
	if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(address)) return undefined;
	const parts = address.split(".").map(Number);
	return parts.every((part) => part <= 255) ? parts : undefined;
}

function ipv6Groups(address: string): number[] | undefined {
	const withoutZone = address.split("%", 1)[0] ?? "";
	if (!withoutZone.includes(":")) return undefined;
	const compressed = withoutZone.split("::");
	if (compressed.length > 2) return undefined;
	const head = pieces(compressed[0] ?? "");
	const tail = compressed.length === 2 ? pieces(compressed[1] ?? "") : [];
	if (!head || !tail) return undefined;
	const groups = [...head, ...tail];
	if (compressed.length === 1) {
		if (groups.length !== 8) return undefined;
		return groups;
	}
	if (groups.length >= 8) return undefined;
	return [...head, ...Array(8 - groups.length).fill(0), ...tail];
}

function pieces(text: string): number[] | undefined {
	if (text === "") return [];
	const parts = text.split(":");
	const groups: number[] = [];
	for (const [index, part] of parts.entries()) {
		const v4 = ipv4Parts(part);
		if (v4) {
			// An IPv4-looking tail is two 16-bit groups, and may only be the last piece.
			const [first, second, third, fourth] = v4;
			if (
				index !== parts.length - 1 ||
				first === undefined ||
				second === undefined ||
				third === undefined ||
				fourth === undefined
			)
				return undefined;
			groups.push((first << 8) + second, (third << 8) + fourth);
		} else {
			if (!/^[0-9a-f]{1,4}$/.test(part)) return undefined;
			groups.push(Number.parseInt(part, 16));
		}
	}
	return groups;
}
