import type { ErrorBoundaryProps } from 'expo-router';

import { ErrorView } from './ui';

export const ErrorBoundary = ({ retry }: ErrorBoundaryProps) => (
  <ErrorView text="V aplikaci se něco pokazilo." onRetry={() => void retry()} />
);
