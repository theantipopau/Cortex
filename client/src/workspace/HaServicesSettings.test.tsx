import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HaServicesSettings } from "./HaServicesSettings";
import type { HaServices, OverlayApi } from "./api";

const off: HaServices = { voice: { enabled: false, running: false, host: "192.168.50.5", port: 10300 }, tools: { enabled: false, running: false, url: null } };
const on: HaServices = { voice: { enabled: true, running: true, host: "192.168.50.5", port: 10300 }, tools: { enabled: true, running: true, url: "http://192.168.50.5:5392/mcp/abc123secretsecretsecret" } };

describe("HaServicesSettings", () => {
  it("turns on the voice and tools and shows exactly what to enter in Home Assistant", async () => {
    const api = {
      haServicesGet: vi.fn(async () => off),
      haServicesSet: vi.fn(async () => on),
      haToolsNewUrl: vi.fn(async () => ({ ...on, tools: { ...on.tools, url: "http://192.168.50.5:5392/mcp/newsecretnewsecretnewsec" } })),
    } as unknown as OverlayApi;
    render(<HaServicesSettings api={api} />);
    fireEvent.click(await screen.findByRole("checkbox", { name: /JARVIS voice for Home Assistant/ }));
    await waitFor(() => expect(api.haServicesSet).toHaveBeenCalledWith({ voice: true }));
    expect(await screen.findByText(/Host 192\.168\.50\.5, port 10300/)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Cortex tools URL" })).toHaveValue(on.tools.url);
    fireEvent.click(screen.getByRole("button", { name: "New URL" }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Cortex tools URL" })).toHaveValue("http://192.168.50.5:5392/mcp/newsecretnewsecretnewsec"));
  });

  it("shows a start error", async () => {
    const api = { haServicesGet: vi.fn(async () => ({ ...on, voice: { ...on.voice, running: false, error: "Port 10300 is in use by another program." } })) } as unknown as OverlayApi;
    render(<HaServicesSettings api={api} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/10300 is in use/);
  });
});
