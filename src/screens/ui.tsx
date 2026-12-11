import type { ReactNode } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useSession, useSessionState } from './hooks';
import { listMessages } from './messages';
import { colors, fonts, sizes } from './theme';

type ButtonProps = {
  title: string;
  onPress: () => void;
  kind?: 'primary' | 'secondary' | 'danger';
  large?: boolean;
  disabled?: boolean;
};

export const Button = ({ title, onPress, kind = 'secondary', large = false, disabled = false }: ButtonProps) => (
  <Pressable
    accessibilityRole="button"
    accessibilityState={{ disabled }}
    disabled={disabled}
    onPress={onPress}
    style={({ pressed }) => [
      styles.button,
      kind === 'primary' && styles.primary,
      large && styles.large,
      pressed && styles.pressed,
      disabled && styles.disabled,
    ]}
  >
    <Text
      style={[
        styles.buttonText,
        kind === 'primary' && styles.onPrimary,
        kind === 'danger' && styles.danger,
        large && styles.largeText,
      ]}
    >
      {title}
    </Text>
  </Pressable>
);

export const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <View style={styles.section}>
    <Text accessibilityRole="header" style={styles.heading}>
      {title}
    </Text>
    {children}
  </View>
);

type AmountRowProps = { name: string; amount: string; note?: string };

export const AmountRow = ({ name, amount, note }: AmountRowProps) => (
  <View style={styles.row}>
    <View style={styles.rowName}>
      <Text style={styles.body}>{name}</Text>
      {note ? <Text style={styles.note}>{note}</Text> : null}
    </View>
    <Text style={styles.amount}>{amount}</Text>
  </View>
);

/** Says everything the app has to say, until the user closes it. */
export const MessageBar = () => {
  const { dismiss } = useSession();
  const { messages } = useSessionState();
  const shown = listMessages(messages);
  if (shown.length === 0) return null;
  return (
    <ScrollView style={styles.messages}>
      {shown.map(({ source, text }) => (
        <View key={source} style={styles.message} accessibilityLiveRegion="polite">
          <Text style={[styles.body, styles.messageText]}>{text}</Text>
          <Button title="Zavřít" onPress={() => dismiss(source)} />
        </View>
      ))}
    </ScrollView>
  );
};

export const Loading = () => (
  <View style={styles.centered}>
    <ActivityIndicator size="large" color={colors.primary} accessibilityLabel="Načítá se" />
  </View>
);

export const ErrorView = ({ text, onRetry }: { text: string; onRetry: () => void }) => {
  const { top, bottom } = useSafeAreaInsets();
  return (
    <View style={[styles.centered, { paddingTop: top, paddingBottom: bottom }]}>
      <Text style={styles.heading}>{text}</Text>
      <Button title="Zkusit znovu" kind="primary" onPress={onRetry} />
    </View>
  );
};

/** The data shown are older; the screen keeps them. */
export const LoadFailed = ({ text, onRetry }: { text: string; onRetry: () => void }) => (
  <View style={[styles.message, styles.failed]} accessibilityLiveRegion="polite">
    <Text style={[styles.body, styles.messageText]}>{text}</Text>
    <Button title="Zkusit znovu" onPress={onRetry} />
  </View>
);

/** `text` is null while the data are being loaded. */
export const NotLoaded = ({ text, onRetry }: { text: string | null; onRetry: () => void }) => (
  <>
    <MessageBar />
    {text === null ? <Loading /> : <ErrorView text={text} onRetry={onRetry} />}
  </>
);

export const confirmChoice = (title: string, text: string, choice: string, onConfirm: () => void): void =>
  Alert.alert(title, text, [
    { text: 'Nechat', style: 'cancel' },
    { text: choice, style: 'destructive', onPress: onConfirm },
  ]);

export const confirmDeletion = (title: string, text: string, onConfirm: () => void): void =>
  confirmChoice(title, text, 'Smazat', onConfirm);

const styles = StyleSheet.create({
  button: {
    minHeight: sizes.touch,
    paddingHorizontal: sizes.space,
    paddingVertical: sizes.gap,
    borderRadius: sizes.radius,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primary: { backgroundColor: colors.primary, borderColor: colors.primary },
  large: { minHeight: sizes.mainButton },
  pressed: { opacity: 0.7 },
  disabled: { opacity: 0.4 },
  buttonText: { fontSize: fonts.body, fontWeight: '600', color: colors.primary, textAlign: 'center' },
  largeText: { fontSize: fonts.title },
  onPrimary: { color: colors.onPrimary },
  danger: { color: colors.error },
  section: { gap: sizes.gap, paddingVertical: sizes.space },
  heading: { fontSize: fonts.heading, fontWeight: '600', color: colors.text },
  body: { fontSize: fonts.body, color: colors.text },
  note: { fontSize: fonts.small, color: colors.muted },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    columnGap: sizes.space,
    paddingVertical: sizes.gap,
  },
  rowName: { flexGrow: 1, flexShrink: 1, flexBasis: '50%' },
  amount: { fontSize: fonts.body, color: colors.text, fontVariant: ['tabular-nums'], marginLeft: 'auto' },
  messages: { flexGrow: 0, maxHeight: '40%', backgroundColor: colors.warning },
  message: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: sizes.gap,
    padding: sizes.gap,
    paddingLeft: sizes.space,
  },
  failed: { backgroundColor: colors.warning },
  messageText: { flexGrow: 1, flexShrink: 1, flexBasis: '60%' },
  centered: {
    flex: 1,
    gap: sizes.space,
    padding: sizes.space,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.background,
  },
});
