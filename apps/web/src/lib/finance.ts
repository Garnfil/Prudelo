import type { TransactionInput } from '@prudelo/contracts';

export const typeLabels: Record<TransactionInput['type'], string> = {
  income: 'Income',
  expense: 'Expense',
  refund: 'Refund',
  transfer: 'Transfer',
  loan_received: 'Loan received',
  loan_repayment: 'Debt repayment',
};
export const money = (value: number) =>
  new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(value / 100);
export const pesos = (value: number) => (value / 100).toFixed(2);
