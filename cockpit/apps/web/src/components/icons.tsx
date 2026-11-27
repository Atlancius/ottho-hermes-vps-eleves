// Icônes SVG inline (trait 1.7, currentColor). Décoratives : aria-hidden.
import type { ReactNode } from "react";

type P = { size?: number };

function Svg({ children, size = 18 }: { children: ReactNode; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {children}
    </svg>
  );
}

export const IconMenu = ({ size }: P) => (
  <Svg size={size}>
    <rect x="3.5" y="4.5" width="17" height="15" rx="3" />
    <path d="M9.5 4.5v15" />
  </Svg>
);
export const IconSearch = ({ size }: P) => (
  <Svg size={size}>
    <circle cx="11" cy="11" r="6.5" />
    <path d="m20 20-4-4" />
  </Svg>
);
export const IconBell = ({ size }: P) => (
  <Svg size={size}>
    <path d="M6 9a6 6 0 1 1 12 0c0 6 2.5 8 2.5 8h-17S6 15 6 9" />
    <path d="M10.3 20.5a1.94 1.94 0 0 0 3.4 0" />
  </Svg>
);
export const IconUser = ({ size }: P) => (
  <Svg size={size}>
    <circle cx="12" cy="8" r="4" />
    <path d="M4 21a8 8 0 0 1 16 0" />
  </Svg>
);
export const IconClose = ({ size }: P) => (
  <Svg size={size}>
    <path d="M6 6l12 12M18 6 6 18" />
  </Svg>
);
export const IconExternal = ({ size = 16 }: P) => (
  <Svg size={size}>
    <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
  </Svg>
);
export const IconChevronLeft = ({ size }: P) => (
  <Svg size={size}>
    <path d="m15 18-6-6 6-6" />
  </Svg>
);
export const IconChevronRight = ({ size = 18 }: P) => (
  <Svg size={size}>
    <path d="m9 18 6-6-6-6" />
  </Svg>
);
export const IconChevronDown = ({ size = 16 }: P) => (
  <Svg size={size}>
    <path d="m6 9 6 6 6-6" />
  </Svg>
);
export const IconArrowRight = ({ size = 16 }: P) => (
  <Svg size={size}>
    <path d="M5 12h14M13 6l6 6-6 6" />
  </Svg>
);
export const IconRefresh = ({ size = 16 }: P) => (
  <Svg size={size}>
    <path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" />
  </Svg>
);
export const IconPlus = ({ size = 16 }: P) => (
  <Svg size={size}>
    <path d="M12 5v14M5 12h14" />
  </Svg>
);
export const IconLock = ({ size = 18 }: P) => (
  <Svg size={size}>
    <rect x="4.5" y="11" width="15" height="10" rx="2.5" />
    <path d="M8 11V7.5a4 4 0 1 1 8 0V11" />
  </Svg>
);
export const IconCheck = ({ size = 16 }: P) => (
  <Svg size={size}>
    <path d="m5 12.5 4.5 4.5L19 7.5" />
  </Svg>
);
export const IconHome = ({ size }: P) => (
  <Svg size={size}>
    <path d="M4 10.5 12 4l8 6.5V19a1.5 1.5 0 0 1-1.5 1.5H15v-6H9v6H5.5A1.5 1.5 0 0 1 4 19z" />
  </Svg>
);
/** Plume ailée d'Hermès : écrire au Maître. */
export const IconWing = ({ size }: P) => (
  <Svg size={size}>
    <path d="M3.5 18.5c5-1 9.5-4.5 12-10.5 1-2.3 3.3-4 5-4-.4 3-1.7 5.6-3.7 7.6" />
    <path d="M7 15.5c2.6.2 5.7-.4 8.3-2.4" />
    <path d="M10.4 12.4c2.2-.1 4.6-.9 6.4-2.5" />
  </Svg>
);
export const IconUsers = ({ size }: P) => (
  <Svg size={size}>
    <circle cx="9" cy="8.5" r="3.5" />
    <path d="M2.5 20a6.5 6.5 0 0 1 13 0" />
    <path d="M16 5.2a3.5 3.5 0 0 1 0 6.6M18.5 14.5A6.5 6.5 0 0 1 21.5 20" />
  </Svg>
);
export const IconChat = ({ size }: P) => (
  <Svg size={size}>
    <path d="M20.5 12a8 8 0 0 1-11.8 7L3.5 20.5 5 15.8A8 8 0 1 1 20.5 12" />
  </Svg>
);
export const IconBuilding = ({ size }: P) => (
  <Svg size={size}>
    <path d="M3.5 20.5h17M5.5 20.5V8l6.5-4 6.5 4v12.5" />
    <path d="M9.5 20.5v-4h5v4M9 10.5h1M14 10.5h1M9 13.5h1M14 13.5h1" />
  </Svg>
);
export const IconSend = ({ size }: P) => (
  <Svg size={size}>
    <path d="M20.5 3.5 10 14M20.5 3.5 14 20.5l-4-6.5-6.5-4z" />
  </Svg>
);
export const IconClip = ({ size }: P) => (
  <Svg size={size}>
    <path d="M20 11.5 12 19.5a5 5 0 0 1-7-7l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7L9.7 17.2a1.7 1.7 0 0 1-2.4-2.4L15 7" />
  </Svg>
);
export const IconMemory = ({ size }: P) => (
  <Svg size={size}>
    <path d="M9 4.5a3 3 0 0 0-3 3 3 3 0 0 0-1.5 5.6A3.2 3.2 0 0 0 9 18.5h.5V4.5z" />
    <path d="M15 4.5a3 3 0 0 1 3 3 3 3 0 0 1 1.5 5.6 3.2 3.2 0 0 1-4.5 5.4h-.5V4.5z" />
    <path d="M12 4.5v15" />
  </Svg>
);
export const IconBook = ({ size }: P) => (
  <Svg size={size}>
    <path d="M4.5 5.5A1.5 1.5 0 0 1 6 4h13.5v14H6a1.5 1.5 0 0 0-1.5 1.5z" />
    <path d="M4.5 19.5A1.5 1.5 0 0 0 6 21h13.5v-3M9 8h6" />
  </Svg>
);
export const IconServer = ({ size }: P) => (
  <Svg size={size}>
    <rect x="3.5" y="4" width="17" height="7" rx="2" />
    <rect x="3.5" y="13" width="17" height="7" rx="2" />
    <path d="M7 7.5h.01M7 16.5h.01M11 7.5h6M11 16.5h6" />
  </Svg>
);
export const IconFolder = ({ size }: P) => (
  <Svg size={size}>
    <path d="M3.5 7A1.5 1.5 0 0 1 5 5.5h4l2 2h8A1.5 1.5 0 0 1 20.5 9v9a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 18z" />
  </Svg>
);
export const IconFile = ({ size }: P) => (
  <Svg size={size}>
    <path d="M14 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8z" />
    <path d="M14 3.5V8h4.5" />
  </Svg>
);
export const IconTerminal = ({ size }: P) => (
  <Svg size={size}>
    <rect x="3" y="4.5" width="18" height="15" rx="2.5" />
    <path d="m7 9.5 3 2.5-3 2.5M12.5 15h4.5" />
  </Svg>
);
export const IconWrench = ({ size }: P) => (
  <Svg size={size}>
    <path d="M14.5 6.5a4.5 4.5 0 0 0 5.6 5.6L13 19.2a2.3 2.3 0 0 1-3.2-3.2l7.1-7.1" />
    <path d="M14.5 6.5 17.5 3.5l3 3-3 3" />
  </Svg>
);
export const IconList = ({ size }: P) => (
  <Svg size={size}>
    <path d="M9 6.5h11M9 12h11M9 17.5h11M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01" />
  </Svg>
);
export const IconOrbit = ({ size }: P) => (
  <Svg size={size}>
    <circle cx="12" cy="12" r="2.5" />
    <ellipse cx="12" cy="12" rx="9.5" ry="4.2" transform="rotate(-20 12 12)" />
    <circle cx="19.6" cy="8.6" r="1.2" fill="currentColor" />
  </Svg>
);
export const IconSun = ({ size = 16 }: P) => (
  <Svg size={size}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4" />
  </Svg>
);
export const IconMoon = ({ size = 16 }: P) => (
  <Svg size={size}>
    <path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5" />
  </Svg>
);
export const IconMonitor = ({ size = 16 }: P) => (
  <Svg size={size}>
    <rect x="3" y="4" width="18" height="12.5" rx="2" />
    <path d="M8.5 20.5h7M12 16.5v4" />
  </Svg>
);
export const IconLogout = ({ size = 16 }: P) => (
  <Svg size={size}>
    <path d="M14.5 4.5H18a1.5 1.5 0 0 1 1.5 1.5v12a1.5 1.5 0 0 1-1.5 1.5h-3.5M10 16.5 5.5 12 10 7.5M5.5 12h10" />
  </Svg>
);
export const IconTelegram = ({ size = 14 }: P) => (
  <Svg size={size}>
    <path d="M20.5 4.5 3.5 11l6 2.2 1.8 6 3.2-3.6 4.5 3.4z" />
    <path d="m9.5 13.2 7-5.2" />
  </Svg>
);
export const IconPause = ({ size = 16 }: P) => (
  <Svg size={size}>
    <path d="M9 5.5v13M15 5.5v13" />
  </Svg>
);
export const IconPlay = ({ size = 16 }: P) => (
  <Svg size={size}>
    <path d="M7.5 5v14l11-7z" />
  </Svg>
);
export const IconAlert = ({ size = 16 }: P) => (
  <Svg size={size}>
    <path d="M12 4 2.8 19.5h18.4z" />
    <path d="M12 10v4M12 17h.01" />
  </Svg>
);
export const IconSparkle = ({ size = 16 }: P) => (
  <Svg size={size}>
    <path d="M12 3.5c.6 4.2 2.3 6 6.5 6.5-4.2.6-5.9 2.3-6.5 6.5-.6-4.2-2.3-5.9-6.5-6.5 4.2-.5 5.9-2.3 6.5-6.5" />
    <path d="M18.5 15.5c.3 1.8 1 2.6 2.8 2.8-1.8.3-2.5 1-2.8 2.8-.3-1.8-1-2.5-2.8-2.8 1.8-.2 2.5-1 2.8-2.8" />
  </Svg>
);
export const IconCalendar = ({ size = 16 }: P) => (
  <Svg size={size}>
    <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" />
    <path d="M3.5 10h17M8 3v4M16 3v4" />
  </Svg>
);
export const IconUpload = ({ size = 16 }: P) => (
  <Svg size={size}>
    <path d="M12 15.5V4M7 8.5l5-5 5 5M4.5 15v3.5A1.5 1.5 0 0 0 6 20h12a1.5 1.5 0 0 0 1.5-1.5V15" />
  </Svg>
);
export const IconShield = ({ size = 16 }: P) => (
  <Svg size={size}>
    <path d="M12 3.5 5 6.2V11c0 4.5 3 8 7 9.5 4-1.5 7-5 7-9.5V6.2z" />
  </Svg>
);
