import { describe, expect, it } from "vitest";
import { networkOf } from "./network";

describe("networkOf", () => {
	it("keeps an IPv4 address whole", () => {
		expect(networkOf("203.0.113.9")).toBe("203.0.113.9");
	});

	it("reduces IPv6 to its first 64 bits, however it is written", () => {
		expect(networkOf("2001:db8:aaaa:bbbb::1")).toBe("2001:db8:aaaa:bbbb");
		expect(networkOf("2001:db8:aaaa:bbbb:cccc::1")).toBe("2001:db8:aaaa:bbbb");
		expect(networkOf("2001:0db8:aaaa:bbbb:0000:0000:0000:0001")).toBe("2001:db8:aaaa:bbbb");
		expect(networkOf("2001:db8:aaaa:bbbc::1")).not.toBe("2001:db8:aaaa:bbbb");
	});

	it("reads an IPv4-mapped IPv6 address as the IPv4 network", () => {
		expect(networkOf("::ffff:192.0.2.4")).toBe("192.0.2.4");
	});

	it("reads no network from a missing or invalid address", () => {
		expect(networkOf(null)).toBeUndefined();
		expect(networkOf("not-an-address")).toBeUndefined();
	});
});
