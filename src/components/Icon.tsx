// Iconografía SVG propia. Trazo con currentColor para heredar el color del texto.

export type IconName =
  | "disc"
  | "refresh"
  | "settings"
  | "folder"
  | "play"
  | "pause"
  | "stop"
  | "check"
  | "alert"
  | "x"
  | "copy"
  | "log"
  | "external"
  | "music"
  | "shield"
  | "chevron-down"
  | "chevron-up"
  | "info"
  | "repair"
  | "sun"
  | "moon"
  | "eject"
  | "plus"
  | "headphones"
  | "prev"
  | "next"
  | "shuffle"
  | "repeat"
  | "queue"
  | "save"
  | "mute"
  | "volume"
  | "equalizer"
  | "visualizer"
  | "skins"
  | "edit"
  | "image"
  | "search"
  | "split"
  | "spinner";

interface Props {
  name: IconName;
  size?: number;
  title?: string;
  className?: string;
}

const paths: Record<IconName, React.ReactNode> = {
  disc: (
    <>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="2.5" />
    </>
  ),
  refresh: (
    <>
      <path d="M20 11a8 8 0 0 0-14.5-4.5L4 8" />
      <path d="M4 3v5h5" />
      <path d="M4 13a8 8 0 0 0 14.5 4.5L20 16" />
      <path d="M20 21v-5h-5" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
    </>
  ),
  folder: <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />,
  play: <path d="M7 5v14l11-7z" />,
  pause: (
    <>
      <path d="M8 5v14" />
      <path d="M16 5v14" />
    </>
  ),
  stop: <rect x="6" y="6" width="12" height="12" rx="1.5" />,
  prev: (
    <>
      <path d="M6 5v14" />
      <path d="M18 5L8 12l10 7z" />
    </>
  ),
  next: (
    <>
      <path d="M18 5v14" />
      <path d="M6 5l10 7-10 7z" />
    </>
  ),
  shuffle: (
    <>
      <path d="M3 7h3.5c1.6 0 3 .8 3.9 2.1l3.2 5.8A4.5 4.5 0 0 0 17.5 17H21" />
      <path d="M3 17h3.5c1.6 0 3-.8 3.9-2.1" />
      <path d="M13.6 9.1A4.5 4.5 0 0 1 17.5 7H21" />
      <path d="M18 4l3 3-3 3" />
      <path d="M18 14l3 3-3 3" />
    </>
  ),
  repeat: (
    <>
      <path d="M17 2l4 4-4 4" />
      <path d="M3 11V9a4 4 0 0 1 4-4h14" />
      <path d="M7 22l-4-4 4-4" />
      <path d="M21 13v2a4 4 0 0 1-4 4H3" />
    </>
  ),
  queue: (
    <>
      <path d="M4 6h12" />
      <path d="M4 12h12" />
      <path d="M4 18h8" />
      <path d="M17 15l4 3-4 3z" />
    </>
  ),
  save: (
    <>
      <path d="M5 3h11l3 3v15H5z" />
      <path d="M8 3v6h8V3" />
      <rect x="8" y="14" width="8" height="7" />
    </>
  ),
  mute: (
    <>
      <path d="M4 10v4h4l5 4V6L8 10z" />
      <path d="M16 9l5 6" />
      <path d="M21 9l-5 6" />
    </>
  ),
  volume: (
    <>
      <path d="M4 10v4h4l5 4V6L8 10z" />
      <path d="M16.5 8.5a5 5 0 0 1 0 7" />
      <path d="M19.5 5.5a9 9 0 0 1 0 13" />
    </>
  ),
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  alert: (
    <>
      <path d="M12 3l10 17H2z" />
      <path d="M12 10v4" />
      <path d="M12 17.5v.5" />
    </>
  ),
  x: (
    <>
      <path d="M6 6l12 12" />
      <path d="M18 6L6 18" />
    </>
  ),
  copy: (
    <>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15V6a2 2 0 0 1 2-2h9" />
    </>
  ),
  log: (
    <>
      <path d="M5 4h14v16H5z" />
      <path d="M8 9h8" />
      <path d="M8 13h8" />
      <path d="M8 17h5" />
    </>
  ),
  external: (
    <>
      <path d="M14 4h6v6" />
      <path d="M20 4l-9 9" />
      <path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5" />
    </>
  ),
  music: (
    <>
      <path d="M9 18V6l11-2v12" />
      <circle cx="6" cy="18" r="3" />
      <circle cx="17" cy="16" r="3" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z" />
      <path d="M9 12l2 2 4-4" />
    </>
  ),
  "chevron-down": <path d="M6 9l6 6 6-6" />,
  "chevron-up": <path d="M6 15l6-6 6 6" />,
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5" />
      <path d="M12 8v.5" />
    </>
  ),
  repair: (
    <>
      <path d="M14.5 5.5a4 4 0 0 0-5.3 5.3L4 16v4h4l5.2-5.2a4 4 0 0 0 5.3-5.3l-2.7 2.7-2.3-2.3z" />
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </>
  ),
  moon: <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />,
  eject: (
    <>
      <path d="M5 15l7-8 7 8z" />
      <path d="M5 19h14" />
    </>
  ),
  plus: (
    <>
      <path d="M12 5v14" />
      <path d="M5 12h14" />
    </>
  ),
  headphones: (
    <>
      <path d="M4 14v-3a8 8 0 0 1 16 0v3" />
      <rect x="4" y="14" width="4" height="6" rx="1.5" />
      <rect x="16" y="14" width="4" height="6" rx="1.5" />
    </>
  ),
  // Vertical faders, each with its knob at a different height.
  equalizer: (
    <>
      <path d="M5 3v6" />
      <path d="M5 13v8" />
      <circle cx="5" cy="11" r="2" />
      <path d="M12 3v11" />
      <path d="M12 18v3" />
      <circle cx="12" cy="16" r="2" />
      <path d="M19 3v2" />
      <path d="M19 9v12" />
      <circle cx="19" cy="7" r="2" />
    </>
  ),
  // A waveform: what a visualizer draws.
  visualizer: <path d="M2 12h3l2.5-7 4 15 4-11 2 3h4.5" />,
  // A paint roller, for the look of the player.
  skins: (
    <>
      <rect x="3" y="4" width="15" height="6" rx="1.5" />
      <path d="M18 7h3v5l-9 2v3" />
      <rect x="10.5" y="17" width="3" height="4.5" rx="1" />
    </>
  ),
  edit: (
    <>
      <path d="M4 20h4L19 9l-4-4L4 16z" />
      <path d="M13.5 6.5l4 4" />
    </>
  ),
  image: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="9" cy="10" r="1.75" />
      <path d="M21 16l-5-5-9 9" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="M20.5 20.5L16 16" />
    </>
  ),
  // One bar cut into pieces: a disc image split into tracks.
  split: (
    <>
      <path d="M3 6h18" />
      <path d="M12 6v4" />
      <path d="M3 18h4" />
      <path d="M10 18h4" />
      <path d="M17 18h4" />
      <path d="M12 10l-7 5" />
      <path d="M12 10v5" />
      <path d="M12 10l7 5" />
    </>
  ),
  spinner: <path d="M12 3a9 9 0 0 1 9 9" />,
};

export function Icon({ name, size = 18, title, className }: Props) {
  return (
    <svg
      className={"icon icon-" + name + (className ? " " + className : "")}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={title ? undefined : true}
      role={title ? "img" : undefined}
    >
      {title ? <title>{title}</title> : null}
      {paths[name]}
    </svg>
  );
}

/** Logotipo: un disco con una raya que se cierra (se "cura"). */
export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg className="logo" width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <circle cx="16" cy="16" r="13" stroke="currentColor" strokeWidth="2" />
      <circle cx="16" cy="16" r="3.5" stroke="currentColor" strokeWidth="2" />
      <path d="M7 22l6-6" stroke="var(--accent)" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M19 13l5-5" stroke="var(--accent)" strokeWidth="2.4" strokeLinecap="round" strokeDasharray="1 3.2" />
    </svg>
  );
}
