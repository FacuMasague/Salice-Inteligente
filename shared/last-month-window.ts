/**
 * Ventanas del cuadro de Inicio (decisión de Facundo del 05/11/2026): el último
 * mes hasta el corte contra el mes anterior hasta el mismo día. Con corte el
 * 05/11 compara del 06/10 al 05/11 contra el 06/09 al 05/10. Un día que no
 * existe en el mes se lleva a su último día (31/03 → 28/02).
 */
export interface LastMonthWindows {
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

const nextDay = (day: string) => {
  const value = new Date(`${day}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString().slice(0, 10);
};

export function lastMonthWindows(through: string): LastMonthWindows {
  const oneMonthBack = shiftMonths(through, -1);
  return {
    current: { from: nextDay(oneMonthBack), through },
    previous: { from: nextDay(shiftMonths(through, -2)), through: oneMonthBack },
  };
}

export const withinWindow = (day: string, window: { from: string; through: string }) => day >= window.from && day <= window.through;
