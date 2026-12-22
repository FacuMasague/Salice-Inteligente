/**
 * Ventanas del resumen de Inicio (decisión de Facundo del 22/12/2026): el mes en
 * curso hasta el corte contra el mes anterior hasta la misma fecha. Con corte el
 * 22/12 compara del 01/12 al 22/12 contra el 01/11 al 22/11. Un día que no
 * existe en el mes anterior se lleva a su último día (31/03 → 28/02).
 */
export interface MonthToDateWindows {
  current: { from: string; through: string };
  previous: { from: string; through: string };
}

const shiftMonths = (day: string, months: number) => {
  const [year, month, date] = day.split('-').map(Number);
  const target = new Date(Date.UTC(year, month - 1 + months, 1, 12));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0, 12)).getUTCDate();
  target.setUTCDate(Math.min(date, lastDay));
  return target.toISOString().slice(0, 10);
};

export function monthToDateWindows(through: string): MonthToDateWindows {
  const previousThrough = shiftMonths(through, -1);
  return {
    current: { from: `${through.slice(0, 7)}-01`, through },
    previous: { from: `${previousThrough.slice(0, 7)}-01`, through: previousThrough },
  };
}

export const withinWindow = (day: string, window: { from: string; through: string }) => day >= window.from && day <= window.through;
