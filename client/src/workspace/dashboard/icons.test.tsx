import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import githubUrl from "../../assets/brand/github-invertocat-white.svg";
import { ProviderBadge, ProviderLogo } from "./icons";
import { providerOf, setProviderCatalog } from "./model";

describe("Copilot provider mark", () => {
  it("renders the official GitHub Invertocat inside the neutral badge", () => {
    const { container } = render(<><ProviderLogo id="copilot" /><ProviderBadge id="copilot" /></>);
    const img = container.querySelector("img");
    expect(img).not.toBeNull();
    expect(githubUrl).toBeTruthy();
    expect(img).toHaveAttribute("src", githubUrl);
    const logos = screen.getAllByRole("img", { name: "GitHub logo" });
    expect(logos).toHaveLength(2);
    for (const logo of logos) expect(logo).toHaveAttribute("title", "GitHub · official mark");
    expect(container.querySelector(".dash-provider-letter")).toBeNull();
    expect(container.querySelector(".dash-provider-badge")).toHaveAttribute("title", "GitHub · official mark");
  });

  it("keeps the worker label Copilot so the mark identifies the provider only", () => {
    expect(providerOf("copilot").label).toBe("Copilot");
    expect(providerOf("copilot").provider).toBe("GitHub");
  });
});

// 3.1.6: a provider with no bundled mark gets a letter tile, never a broken image.
describe("letter-tile fallback", () => {
  it("ProviderBadge shows a letter tile with the provider's initials for an id with no bundled mark", () => {
    setProviderCatalog([{ id: "openrouter", label: "OpenRouter", accent: "#f87171", initials: "OR", trains: false, readOnly: true, keyUrl: "https://openrouter.ai/settings/keys", limits: "" }]);
    try {
      const { container } = render(<ProviderBadge id="openrouter" />);
      expect(container.querySelector("img")).toBeNull();
      expect(container.querySelector(".dash-provider-letter")?.textContent).toBe("OR");
      const badge = container.querySelector(".dash-provider-badge") as HTMLElement;
      expect(badge.style.backgroundColor).toContain("rgba(248, 113, 113");
      expect(badge).toHaveAttribute("title", "OpenRouter · lettered badge");
    } finally { setProviderCatalog([]); }
  });
});
