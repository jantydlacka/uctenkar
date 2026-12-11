import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { FlatList, Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { formatAmount, skippedLabel, statusLabel } from '../core/labels';
import { formatDate } from '../core/months';
import type { ReceiptDetail } from '../data/receipts';
import { allowedActions, discountLines, isPaidAgain, itemLines, loadDetail, vatLines } from './detail';
import type { DetailData } from './detail';
import { useLoaded, useOccupied, useSession } from './hooks';
import { colors, fonts, sizes } from './theme';
import { AmountRow, Button, confirmChoice, confirmDeletion, LoadFailed, MessageBar, NotLoaded, Section } from './ui';

type Occupied = { occupied: boolean };

const Actions = ({ receipt, occupied }: { receipt: ReceiptDetail } & Occupied) => {
  const { confirm, notDuplicate, retry, remove } = useSession();
  const { id } = receipt;
  const allowed = allowedActions(receipt);
  const confirmRemoval = () =>
    confirmDeletion('Smazat účtenku?', 'Účtenka i její fotky se smažou natrvalo.', () => void remove(id));
  const sendAgain = () => {
    if (!isPaidAgain(receipt)) {
      void retry(id);
      return;
    }
    confirmChoice(
      'Přepsat účtenku znovu?',
      'Účtenka se znovu odešle k přepisu a přepis se znovu zaplatí z vašeho účtu.',
      'Odeslat znovu',
      () => void retry(id),
    );
  };
  return (
    <View style={styles.actions}>
      {allowed.includes('confirm') ? (
        <Button title="Je to v pořádku" kind="primary" disabled={occupied} onPress={() => void confirm(id)} />
      ) : null}
      {allowed.includes('notDuplicate') ? (
        <Button title="Není duplicita" disabled={occupied} onPress={() => void notDuplicate(id)} />
      ) : null}
      {allowed.includes('retry') ? (
        <Button title="Zkusit znovu" disabled={occupied} onPress={sendAgain} />
      ) : null}
      {allowed.includes('delete') ? (
        <Button title="Smazat" kind="danger" disabled={occupied} onPress={confirmRemoval} />
      ) : null}
    </View>
  );
};

const Original = ({ original }: { original: ReceiptDetail }) => {
  const { push } = useRouter();
  const { id, shop, date, takenAt } = original;
  return (
    <View style={styles.actions}>
      <Text style={styles.body}>Stejnou účtenku už aplikace má:</Text>
      <Button
        title={`${shop ?? 'Účtenka'}, ${formatDate(date ?? takenAt)}`}
        onPress={() => push({ pathname: '/receipt/[id]', params: { id } })}
      />
    </View>
  );
};

const Findings = ({ findings, skipped }: Pick<ReceiptDetail, 'findings' | 'skipped'>) => {
  const unchecked = skippedLabel(skipped);
  if (findings.length === 0 && unchecked === null) return null;
  return (
    <Section title="Kontrola přepisu">
      {findings.map(({ text, severity }, index) => (
        <Text key={index} style={severity === 'error' ? styles.error : styles.body}>
          {text}
        </Text>
      ))}
      {unchecked ? <Text style={styles.muted}>{unchecked}</Text> : null}
    </Section>
  );
};

/** While a receipt is being sent, its photo may be replaced by a smaller one. */
const Photo = ({ file, onMissing }: { file: string; onMissing: () => void }) => {
  const { push } = useRouter();
  const { photoUri } = useSession();
  const [missing, setMissing] = useState(false);
  if (missing) return <Text style={styles.muted}>Fotku nejde zobrazit.</Text>;
  return (
    <Pressable
      accessibilityRole="imagebutton"
      accessibilityLabel="Zvětšit fotku"
      onPress={() => push({ pathname: '/photo', params: { file } })}
    >
      <Image
        source={{ uri: photoUri(file) }}
        style={styles.photo}
        onError={() => {
          setMissing(true);
          onMissing();
        }}
      />
    </Pressable>
  );
};

type HeaderProps = DetailData & Occupied & { onMissing: () => void };

const Header = ({ receipt, original, occupied, onMissing }: HeaderProps) => {
  const { shop, date, takenAt, transcript, totalHalere, currency, error, files, items } = receipt;
  return (
    <View style={styles.header}>
      <Text style={styles.shop}>{shop ?? 'Účtenka'}</Text>
      <Text style={styles.body}>
        {date === null ? `Vyfoceno ${formatDate(takenAt)}` : [formatDate(date), transcript?.cas].filter(Boolean).join(', ')}
      </Text>
      {totalHalere === null ? null : (
        <Text style={styles.total} adjustsFontSizeToFit numberOfLines={1}>
          {formatAmount(totalHalere, currency)}
        </Text>
      )}
      <Text style={styles.body}>{statusLabel(receipt)}</Text>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {original ? <Original original={original} /> : null}
      <Findings findings={receipt.findings} skipped={receipt.skipped} />
      <Actions receipt={receipt} occupied={occupied} />
      {files.length > 0 ? (
        <Section title="Fotky">
          <ScrollView horizontal contentContainerStyle={styles.photos}>
            {files.map((file) => (
              <Photo key={file} file={file} onMissing={onMissing} />
            ))}
          </ScrollView>
        </Section>
      ) : null}
      {items.length > 0 ? (
        <Text accessibilityRole="header" style={styles.heading}>
          Položky
        </Text>
      ) : null}
    </View>
  );
};

const Footer = ({ receipt }: { receipt: ReceiptDetail }) => {
  const vat = vatLines(receipt);
  return (
    <View style={styles.footer}>
      {discountLines(receipt).map(({ name, amount }, index) => (
        <AmountRow key={index} name={name} amount={amount} />
      ))}
      {vat.length > 0 ? (
        <Section title="Z toho DPH">
          {vat.map(({ name, amount }, index) => (
            <AmountRow key={index} name={name} amount={amount} />
          ))}
        </Section>
      ) : null}
    </View>
  );
};

export const DetailScreen = () => {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { db } = useSession();
  const router = useRouter();
  const { bottom } = useSafeAreaInsets();
  const load = useCallback(() => loadDetail(db, id), [db, id]);
  const { data, failed, settling, reload } = useLoaded(load);
  const occupied = useOccupied() || settling;

  const isGone = data === null;
  useEffect(() => {
    if (!isGone) return;
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }, [isGone, router]);

  const failure = 'Účtenku se nepodařilo načíst.';
  if (!data) return <NotLoaded text={failed ? failure : null} onRetry={reload} />;
  return (
    <View style={styles.screen}>
      <MessageBar />
      {failed ? <LoadFailed text={failure} onRetry={reload} /> : null}
      <FlatList
        style={styles.screen}
        contentContainerStyle={[styles.content, { paddingBottom: bottom + sizes.space }]}
        data={itemLines(data.receipt)}
        keyExtractor={(_, index) => String(index)}
        renderItem={({ item }) => <AmountRow {...item} />}
        ListHeaderComponent={<Header {...data} occupied={occupied} onMissing={reload} />}
        ListFooterComponent={<Footer receipt={data.receipt} />}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: sizes.space },
  header: { gap: sizes.gap },
  footer: { paddingTop: sizes.space },
  shop: { fontSize: fonts.title, fontWeight: '600', color: colors.text },
  total: { fontSize: fonts.total, fontWeight: '700', color: colors.text },
  heading: { fontSize: fonts.heading, fontWeight: '600', color: colors.text },
  body: { fontSize: fonts.body, color: colors.text },
  muted: { fontSize: fonts.body, color: colors.muted },
  error: { fontSize: fonts.body, color: colors.error },
  actions: { gap: sizes.gap, paddingVertical: sizes.gap },
  photos: { gap: sizes.gap },
  photo: { width: 120, height: 160, borderRadius: sizes.radius, backgroundColor: colors.surface },
});
