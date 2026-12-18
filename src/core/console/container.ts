// The "Open external links in a container" add-on handles `ext+container:` links inside Firefox.

import { hashColour, type ColourId } from "../../shared/colours";

/** Our colour ids are Firefox's names. */
export function containerColour(name: string, colour?: ColourId): string {
  return colour ?? hashColour(name);
}

/** The add-on sets the colour when it creates the container. An existing container keeps its colour. */
export function containerUrl(url: string, container: string, colour?: ColourId): string {
  const params = new URLSearchParams({ name: container, url, color: containerColour(container, colour), icon: "fingerprint" });
  return `ext+container:${params.toString()}`;
}
