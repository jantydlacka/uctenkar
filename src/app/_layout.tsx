import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';

import { errorText } from '../screens/errorText';
import { openSession } from '../screens/expo-session';
import { SessionContext, useOpening } from '../screens/hooks';
import { SettingsButton } from '../screens/SettingsButton';
import { colors } from '../screens/theme';
import { ErrorView, Loading } from '../screens/ui';

export { ErrorBoundary } from '../screens/ErrorBoundary';

const Content = () => {
  const { result, retry } = useOpening(openSession);
  if (!result) return <Loading />;
  if (!result.ok) {
    return <ErrorView text={errorText(result.error, 'Data v telefonu se nepodařilo otevřít.')} onRetry={retry} />;
  }
  return (
    <SessionContext value={result.data}>
      <Stack
        screenOptions={{
          headerTintColor: colors.text,
          headerStyle: { backgroundColor: colors.background },
          contentStyle: { backgroundColor: colors.background },
        }}
      >
        <Stack.Screen name="index" options={{ title: 'Účtenkář', headerRight: () => <SettingsButton /> }} />
        <Stack.Screen name="receipt/[id]" options={{ title: 'Účtenka' }} />
        <Stack.Screen name="photo" options={{ title: 'Fotka' }} />
        <Stack.Screen name="settings" options={{ title: 'Nastavení' }} />
      </Stack>
    </SessionContext>
  );
};

export default function RootLayout() {
  return (
    <>
      <StatusBar style="dark" />
      <Content />
    </>
  );
}
