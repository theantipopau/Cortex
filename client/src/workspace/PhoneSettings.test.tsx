import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PhoneSettings } from "./PhoneSettings";
import type { OverlayApi, PhoneInfo } from "./api";

const off: PhoneInfo = { enabled: false, running: false, host: "127.0.0.1", port: 5390, codeActive: false, devices: [] };
const on: PhoneInfo = { ...off, enabled: true, running: true, devices: [{ id: "d1", name: "Pixel 9", createdAt: 0, lastSeen: 0 }] };

describe("PhoneSettings", () => {
  it("turns the link on, shows the Tailscale command, makes a pairing code and revokes a phone", async () => {
    const api = {
      phoneGet: vi.fn(async () => off),
      phoneSet: vi.fn(async () => on),
      phoneCode: vi.fn(async () => ({ code: "123456", expiresAt: Date.now() + 600000 })),
      phoneRevoke: vi.fn(async () => ({ ...on, devices: [] })),
    } as unknown as OverlayApi;
    render(<PhoneSettings api={api} />);
    const box = await screen.findByRole("checkbox", { name: /Phone link/ });
    fireEvent.click(box);
    await waitFor(() => expect(api.phoneSet).toHaveBeenCalledWith({ enabled: true }));
    expect(await screen.findByText(/tailscale serve --bg 5390/)).toBeInTheDocument();
    expect(screen.getByText("Pixel 9")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Pair a phone" }));
    expect(await screen.findByText("123456")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remove Pixel 9" }));
    await waitFor(() => expect(api.phoneRevoke).toHaveBeenCalledWith("d1"));
    await waitFor(() => expect(screen.queryByText("Pixel 9")).toBeNull());
  });

  it("shows which phones have alerts on, sends a test alert, and gives the iPhone install steps", async () => {
    const two: PhoneInfo = { ...on, devices: [{ id: "d1", name: "iPhone", createdAt: 0, lastSeen: 0, push: true }, { id: "d2", name: "Old phone", createdAt: 0, lastSeen: 0, push: false }] };
    const api = { phoneGet: vi.fn(async () => two), phoneTestAlert: vi.fn(async () => ({ sent: 1 })) } as unknown as OverlayApi;
    render(<PhoneSettings api={api} />);
    expect(await screen.findByText("iPhone")).toBeInTheDocument();
    const rows = screen.getAllByRole("listitem").map((li) => li.textContent);
    expect(rows[0]).toMatch(/iPhone.*alerts on/);
    expect(rows[1]).toMatch(/Old phone.*alerts off/);
    expect(screen.getByText(/Add to Home Screen/)).toBeInTheDocument();
    expect(screen.getByText(/Home Assistant decision alerts stop while a phone has alerts on/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Send a test alert" }));
    await waitFor(() => expect(api.phoneTestAlert).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/Test alert sent to 1 phone/)).toBeInTheDocument();
  });

  it("checks the Tailscale setup and says what is missing or where to open it (3.1.7)", async () => {
    const results = [
      { installed: false, serving: false, url: null },
      { installed: true, serving: false, url: null },
      { installed: true, serving: true, url: "https://pc.tail1234.ts.net" },
    ];
    const api = { phoneGet: vi.fn(async () => on), phoneTailscale: vi.fn(async () => results.shift()) } as unknown as OverlayApi;
    render(<PhoneSettings api={api} />);
    const check = await screen.findByRole("button", { name: "Check setup" });
    fireEvent.click(check);
    expect(await screen.findByText(/Tailscale is not installed on this PC/)).toBeInTheDocument();
    fireEvent.click(check);
    expect(await screen.findByText(/not serving port 5390/)).toBeInTheDocument();
    fireEvent.click(check);
    expect(await screen.findByRole("link", { name: "https://pc.tail1234.ts.net" })).toHaveAttribute("href", "https://pc.tail1234.ts.net");
  });

  it("shows a start error and renders nothing without the API", async () => {
    const api = { phoneGet: vi.fn(async () => ({ ...off, enabled: true, error: "Port 5390 is in use by another program." })) } as unknown as OverlayApi;
    render(<PhoneSettings api={api} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/in use/);
    const { container } = render(<PhoneSettings api={{} as OverlayApi} />);
    expect(container).toBeEmptyDOMElement();
  });
});
