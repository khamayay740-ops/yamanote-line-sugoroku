import { type Map as MapLibreMap, Marker } from "maplibre-gl";
import { useEffect, useRef } from "react";
import type { Position } from "../../types/data";
import type { LivePosition } from "../game/animation/livePosition";

export interface OpponentOnMap {
  readonly name: string;
  readonly position: Position | null;
  /** Per-frame position of a running move; overrides `position` once set. */
  readonly livePosition: LivePosition;
  /** A new key moves the camera to the opponent once. */
  readonly focusKey: number;
}

const FOCUS_EASE_MS = 600;

/** A pin above the station, so both players stay visible when they share one. */
function createPin(): HTMLElement {
  const element = document.createElement("div");
  element.className = "map-opponent";
  element.setAttribute("aria-hidden", "true");
  const name = document.createElement("span");
  name.className = "map-opponent__name";
  element.append(name);
  return element;
}

/** Moves the DOM marker directly: animation frames never re-render the map. */
export function useOpponentMarker(map: MapLibreMap | null, opponent: OpponentOnMap | undefined): void {
  const markerRef = useRef<Marker | null>(null);
  const shown = opponent !== undefined && opponent.position !== null;
  useEffect(() => {
    if (!map || !shown) return;
    const marker = new Marker({ element: createPin(), anchor: "bottom" }).setLngLat(map.getCenter()).addTo(map);
    markerRef.current = marker;
    return () => {
      marker.remove();
      markerRef.current = null;
    };
  }, [map, shown]);

  const position = opponent?.position ?? null;
  const livePosition = opponent?.livePosition;
  useEffect(() => {
    const place = (): void => {
      const current = livePosition?.get() ?? position;
      if (current) markerRef.current?.setLngLat(current);
    };
    place();
    return livePosition?.subscribe(place);
  }, [map, shown, position, livePosition]);

  const name = opponent?.name;
  useEffect(() => {
    const label = markerRef.current?.getElement().querySelector(".map-opponent__name");
    if (label && name !== undefined) label.textContent = name;
  }, [map, shown, name]);

  const focusKey = opponent?.focusKey ?? 0;
  const handledFocusKey = useRef(focusKey);
  useEffect(() => {
    if (!map || handledFocusKey.current === focusKey) return;
    handledFocusKey.current = focusKey;
    const center = markerRef.current?.getLngLat();
    if (center) map.easeTo({ center, duration: FOCUS_EASE_MS });
  }, [map, focusKey]);
}
