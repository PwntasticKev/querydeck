import React from "react";
import { Database } from "lucide-react";

export function Mark({ size = 30 }) {
  return (
    <svg
      className="querydeck"
      xmlns="http://www.w3.org/2000/svg"
      viewBox="-62 -31 124 70"
      width={size}
      height={(size * 70) / 124}
      aria-hidden="true"
    >
      <Skateboard />
    </svg>
  );
}

export function DesktopIcon({ size }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 128 128"
      width={size}
      height={size}
    >
      <defs>
        <pattern
          id="checks"
          width="32"
          height="32"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(12 64 64)"
        >
          <rect width="32" height="32" fill="#352749" />
          <path d="M0 0H16V16H0ZM16 16H32V32H16Z" fill="#49365f" />
        </pattern>
      </defs>
      <rect x="4" y="4" width="120" height="120" rx="27" fill="url(#checks)" />
      <g transform="translate(66 61) rotate(-36) scale(.94)">
        <Skateboard />
      </g>
    </svg>
  );
}

function Skateboard() {
  const ink = "#241820";
  const paper = "#fff3d5";
  return (
    <g strokeLinejoin="round">
      <path
        fill={paper}
        stroke={paper}
        strokeWidth="10"
        d="M-54-7C-54-20-44-26-30-23Q0-17 30-23C44-26 54-20 54-7V0Q53 13 38 15A10 10 0 1 1 25 16H-25A10 10 0 1 1-38 15Q-53 13-54 0Z"
      />
      <g stroke={ink} strokeWidth="5">
        {[-32, 32].map((x) => (
          <g key={x}>
            <circle cx={x} cy="23" r="10" fill={paper} />
            <circle cx={x} cy="23" r="3.5" fill={ink} stroke="none" />
          </g>
        ))}
        <path fill="#ffb51b" d="M-54-7V0Q-53 16-31 16H31Q53 16 54 0V-7Z" />
        <path
          fill="#ff512b"
          d="M-54-7C-54-20-44-26-30-23Q0-17 30-23C44-26 54-20 54-7Q54 9 31 9H-31Q-54 9-54-7Z"
        />
      </g>

      <g transform="translate(-3 -6) skewX(-10) scale(1.15 .93)" fill={ink}>
        <path d="M-9-10H-23Q-29-10-29-4V-2Q-29 2-24 3L-17 4V5H-29V10H-15Q-9 10-9 4V2Q-9-2-14-3L-21-4V-5H-9Z" />
        <path
          fillRule="evenodd"
          d="M0-10H9Q15-10 15-4V4Q15 7 13 8L17 13H9L7 10H0Q-6 10-6 4V-4Q-6-10 0-10ZM1-4V4H8V-4Z"
        />
        <path d="M18-10H25V4H35V10H18Z" />
      </g>
    </g>
  );
}

// Locally drawn engine marks. No external image requests at connection time.
const marks = {
  SQLite: (
    <>
      <path fill="var(--sqlite)" d="M2 5q0-3 3-3h15v27H5q-3 0-3-3z" />
      <path fill="var(--sqlitePaper)" d="M4 6q0-2 2-2h11v23H6q-2 0-2-2z" />
      <path
        fill="var(--sqlite)"
        d="M9 30Q14 6 30 1Q29 9 25 13l-6 2 4 1-5 5-4 1q6-11 12-16Q15 14 11 30z"
      />
    </>
  ),
  PostgreSQL: (
    <g
      fill="var(--pg)"
      stroke="var(--base)"
      strokeWidth="1.25"
      strokeLinejoin="round"
    >
      <path d="M13 4C3 0-1 6 3 16s5 10 9 3h8q5 9 9-5Q34-1 19 4" />
      <path d="M21 17c6 4 9 1 10 3q-2 4-8 3v4q-1 5-6 3-2 0-2-8-6 4-9 0 6 0 7-5C4 4 21-3 25 11q-5 0-4 6Z" />
      <path fill="none" d="M15 22q0-10-5-10m11 5 2 6" />
      <circle cx="13" cy="10" r="1" />
      <circle cx="21" cy="9" r=".8" />
    </g>
  ),
  MySQL: (
    <g
      fill="none"
      stroke="var(--mysql)"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M3 5Q1 0 8 4q6 1 9 6l4 7q4 1 8 7l-7-2q5 3 6 7l-10-8Q9 18 8 11z" />
      <path d="m12 15-1 6-3-9" />
      <circle cx="8" cy="7" r=".6" />
    </g>
  ),
  MariaDB: (
    <>
      <path
        fill="var(--maria)"
        d="M1 24q9 0 15-11C20 5 25 8 31 5q-1 7-6 9-7 12-16 10l-6 5 1-4z"
      />
      <path fill="var(--maria)" d="m15 22 7-5-2 8z" />
      <circle cx="25" cy="10" r="1" fill="var(--base)" />
    </>
  ),
  CockroachDB: (
    <g
      stroke="var(--roach)"
      strokeWidth="2.6"
      fill="none"
      strokeLinecap="round"
    >
      <circle cx="16" cy="17" r="12" />
      <path d="M5 12q11 2 11 16 0-14 11-16M8 2l8 9 8-9" />
    </g>
  ),
  Aurora: (
    <g fill="none" stroke="var(--aurora)" strokeWidth="2.1">
      <ellipse cx="16" cy="7" rx="11" ry="4" />
      <path d="M5 7v17c0 6 22 6 22 0V7M5 15c0 6 22 6 22 0" />
      <path
        fill="var(--aurora)"
        stroke="var(--base)"
        strokeWidth="1"
        d="m17 8-7 12h5l-1 7 8-13h-5z"
      />
    </g>
  ),
};
export function EngineLogo({ name, size = 20 }) {
  const glyph = marks[name?.includes("Aurora") ? "Aurora" : name];
  return glyph ? (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 32 32">
      {glyph}
    </svg>
  ) : (
    <Database size={size} />
  );
}
