import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useSession, useSessionState } from './hooks';
import type { ImportPlan } from '../transfer/backup';
import type { KeyResult, SessionState } from './session';
import { colors, fonts, sizes } from './theme';
import { Button, confirmDeletion, MessageBar, Section } from './ui';

const KEY_STATES: Record<SessionState['key'], string> = {
  unknown: '',
  saved: 'Klíč je uložený.',
  missing: 'Klíč zatím není uložený.',
  unreadable: 'Uložený klíč nejde přečíst. Vložte ho prosím znovu.',
};

const KEY_RESULTS: Record<KeyResult, string> = {
  checking: 'Ověřuji klíč…',
  invalid: 'Klíč neplatí, proto se neuložil. Zkontrolujte, že jste ho zkopírovali celý.',
  unverified: 'Klíč se teď nepodařilo ověřit, proto se zatím neuložil.',
  saved: 'Klíč funguje a uložil se.',
  savedUnverified: 'Klíč se uložil, ale bez ověření.',
  notSaved: 'Klíč se nepodařilo uložit. Zkuste to prosím znovu.',
  removed: 'Klíč se smazal.',
  notRemoved: 'Klíč se nepodařilo smazat. Zkuste to prosím znovu.',
};

const KeySection = () => {
  const { submitKey, saveUnverifiedKey, removeKey, forgetKeyResult } = useSession();
  const { key, keyResult } = useSessionState();
  const [text, setText] = useState('');
  const checking = keyResult === 'checking';
  const empty = text.trim() === '';

  useEffect(() => forgetKeyResult, [forgetKeyResult]);

  const change = (next: string) => {
    setText(next);
    forgetKeyResult();
  };
  const clearIf = (saved: boolean) => {
    if (saved) setText('');
  };
  const submit = async () => clearIf(await submitKey(text));
  const saveAnyway = async () => clearIf(await saveUnverifiedKey(text));
  const confirmRemoval = () =>
    confirmDeletion('Smazat API klíč?', 'Bez klíče se účtenky nebudou přepisovat.', () => void removeKey());

  return (
    <Section title="API klíč">
      <Text style={styles.body}>{KEY_STATES[key]}</Text>
      <TextInput
        accessibilityLabel="API klíč"
        placeholder={key === 'saved' ? 'Vložit jiný klíč' : 'Vložit klíč'}
        placeholderTextColor={colors.muted}
        style={styles.input}
        value={text}
        onChangeText={change}
        onSubmitEditing={() => void submit()}
        editable={!checking}
        secureTextEntry
        autoCapitalize="none"
        autoComplete="off"
        autoCorrect={false}
        importantForAutofill="no"
        spellCheck={false}
      />
      {keyResult ? (
        <Text style={styles.body} accessibilityLiveRegion="polite">
          {KEY_RESULTS[keyResult]}
        </Text>
      ) : null}
      {keyResult === 'unverified' && !empty ? (
        <Button title="Uložit i bez ověření" onPress={() => void saveAnyway()} />
      ) : null}
      <Button
        title="Ověřit a uložit"
        kind="primary"
        disabled={empty || checking}
        onPress={() => void submit()}
      />
      {key === 'saved' || key === 'unreadable' ? (
        <Button title="Smazat klíč" kind="danger" disabled={checking} onPress={confirmRemoval} />
      ) : null}
      <Text style={styles.muted}>
        S klíčem aplikace posílá fotky účtenek k přepisu službě Claude a přepis se platí z vašeho účtu. Klíč se
        uloží jen v tomto telefonu.
      </Text>
    </Section>
  );
};

const planText = ({ receipts, added, skipped, paid }: ImportPlan): string =>
  [
    `Účtenek v záloze: ${receipts}. Nových: ${added.length}. Už v aplikaci, zůstanou beze změny: ${skipped}.`,
    ...(paid > 0 ? [`Bez přepisu: ${paid}, pošlou se k přepisu a každý přepis se platí z vašeho účtu.`] : []),
  ].join(' ');

const TransferSection = () => {
  const { exportBackup, chooseBackup, confirmImport, cancelImport } = useSession();
  const { busy, text, plan } = useSessionState().transfer;
  const locked = busy || plan !== null;
  return (
    <Section title="Záloha a přenos">
      <Text style={styles.muted}>
        Záloha obsahuje účtenky a jejich fotky. Rozfocené účtenky ani API klíč v ní nejsou. Import přidá jen účtenky, které v aplikaci ještě nejsou.
      </Text>
      <Button title="Exportovat" disabled={locked} onPress={() => void exportBackup()} />
      <Button title="Importovat" disabled={locked} onPress={() => void chooseBackup()} />
      {text ? (
        <Text style={styles.body} accessibilityLiveRegion="polite">
          {text}
        </Text>
      ) : null}
      {plan ? (
        <>
          <Text style={styles.body} accessibilityLiveRegion="polite">
            {planText(plan)}
          </Text>
          <Button title="Importovat zálohu" kind="primary" onPress={() => void confirmImport()} />
          <Button title="Zrušit" onPress={cancelImport} />
        </>
      ) : null}
    </Section>
  );
};

export const SettingsScreen = () => {
  const { bottom } = useSafeAreaInsets();
  return (
    <>
      <MessageBar />
      <ScrollView
        style={styles.screen}
        contentContainerStyle={[styles.content, { paddingBottom: bottom + sizes.space }]}
        keyboardShouldPersistTaps="handled"
      >
        <KeySection />
        <TransferSection />
      </ScrollView>
    </>
  );
};

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { paddingHorizontal: sizes.space },
  body: { fontSize: fonts.body, color: colors.text },
  muted: { fontSize: fonts.body, color: colors.muted },
  input: {
    minHeight: sizes.touch,
    paddingHorizontal: sizes.space,
    borderWidth: 1,
    borderColor: colors.muted,
    borderRadius: sizes.radius,
    fontSize: fonts.body,
    color: colors.text,
  },
});
