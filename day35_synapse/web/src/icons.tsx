import type { SVGProps } from 'react';
const paths = {
  history:'M3 5v5h5 M3 10a9 9 0 1 1 2 8 M12 7v5l3 2', stop:'M6 6h12v12H6z',
  notes:'M6 3h8l4 4v14H6z M14 3v5h5 M9 12h6 M9 16h6', tasks:'M9 10l2 2 4-4 M5 4h14v16H5z M9 16h6', chat:'M4 5h16v12H9l-5 4z M8 10h8 M8 13h5',
  plus:'M12 5v14 M5 12h14', search:'M16 16l5 5 M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0', star:'m12 3 2.8 5.8 6.4.9-4.6 4.5 1.1 6.4-5.7-3-5.7 3 1.1-6.4-4.6-4.5 6.4-.9z',
  archive:'M3 4h18v5H3z M5 9v11h14V9 M10 13h4', lock:'M6 11h12v10H6z M8 11V7a4 4 0 0 1 8 0v4 M12 15v2',
  back:'M19 12H5 M11 6l-6 6 6 6', moon:'M20 15a9 9 0 0 1-11-11 9 9 0 1 0 11 11z', sun:'M12 2v3 M12 19v3 M2 12h3 M19 12h3 M5 5l2 2 M17 17l2 2 M19 5l-2 2 M7 17l-2 2 M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  logout:'M10 5H4v14h6 M8 12h12 M16 8l4 4-4 4', spark:'m12 2 2.6 7.4 7.4 2.6-7.4 2.6L12 22l-2.6-7.4L2 12l7.4-2.6z',
  arrow:'M4 12h16 M14 6l6 6-6 6', link:'M10 13l4-4 M8 16l-2 2a3 3 0 0 1-4-4l4-4a3 3 0 0 1 4 0 M14 14a3 3 0 0 0 4 0l4-4a3 3 0 0 0-4-4l-2 2',
  brain:'M3 12h7l5-6 5 6-5 6-5-6 M3 11v2 M10 11v2 M15 5v2 M15 17v2 M20 11v2', filter:'M4 6h16 M7 12h10 M10 18h4',
} as const;
export type IconName = keyof typeof paths;
export function Icon({ name, ...props }: SVGProps<SVGSVGElement> & { name: IconName }) {
  return <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}><path d={paths[name]}/></svg>;
}
