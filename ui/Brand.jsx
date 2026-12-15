import React from "react";
import { Database } from "lucide-react";
// A raised deck with a terminal prompt and two exposed wheels.
export function Mark({ size = 30 }) {
  return (
    <svg
      className="querydeck"
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 32 32"
      width={size}
      height={size}
      aria-hidden="true"
    >
      <g transform="translate(16.6 15.6) rotate(-38) scale(.89)">
        {[-10, 10].map((x) => (
          <g key={x}>
            <path d={`M${x} 2v6`} stroke="var(--deckEdge)" strokeWidth="3" />
            <circle cx={x} cy="8.1" r="3.65" fill="var(--brandAlt)" />
            <circle cx={x} cy="8.1" r="1.25" fill="var(--deckHub)" />
          </g>
        ))}
        <path
          d="M-18 -3.7Q-18 5 -10 5H10Q18 5 18 -3.7Z"
          fill="var(--deckEdge)"
        />
        <path
          d="M-18 -4Q-18 -10 -11 -9L-6 -8H6L11 -9Q18 -10 18 -4C18 0 14 2.1 10 2.1H-10C-14 2.1 -18 0 -18 -4Z"
          fill="var(--brand)"
        />
        <path
          d="M-5.7 -6.15L-2 -3L-5.7 .15M1 0H6.2"
          fill="none"
          stroke="var(--deckInk)"
          strokeWidth="2.35"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {size >= 40 &&
          [-12.5, -10.3, 10.3, 12.5].map((x) => (
            <g key={x} fill="var(--deckEdge)">
              <circle cx={x} cy="-5.3" r=".68" />
              <circle cx={x} cy="-2" r=".68" />
            </g>
          ))}
      </g>
    </svg>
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
