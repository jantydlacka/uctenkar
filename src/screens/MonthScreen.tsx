import { useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { categoryLabel, formatAmount, monthNotes, photoCount, statusLabel, waitingLabel } from '../core/labels';
import { localDate } from '../core/localTime';
import { formatCzk } from '../core/money';
import { formatDate, formatMonth } from '../core/months';
import type { ReceiptRow } from '../core/overview';
import type { Draft } from '../data/receipts';
import { useLoaded, useOccupied, useSession, useSessionState } from './hooks';
import { barFractions, draftBeingPhotographed, extraSums, loadMonth, offersSending } from './month';
import type { MonthData } from './month';
import { colors, fonts, sizes } from './theme';
import { AmountRow, Button, confirmDeletion, LoadFailed, MessageBar, NotLoaded, Section } from './ui';

const KeyPrompt = () => {
  const { push } = useRouter();
  const { key } = useSessionState();
  if (key !== 'missing' && key !== 'unreadable') return null;
  return (
    <View style={styles.prompt}>
      <Text style={styles.body}>
        {key === 'missing'
          ? 'Aby aplikace mohla účtenky přepisovat, vložte API klíč.'
          : 'Uložený API klíč nejde přečíst. Vložte ho prosím znovu.'}
      </Text>
      <Button title="Vložit API klíč" kind="primary" onPress={() => push('/settings')} />
    </View>
  );
};

const useDraftRemoval = (id: string) => {
  const { remove } = useSession();
  return () => confirmDeletion('Smazat rozfocenou účtenku?', 'Fotky se smažou natrvalo.', () => void remove(id));
};

type Occupied = { occupied: boolean };

const DraftCard = ({ draft, occupied }: { draft: Draft } & Occupied) => {
  const { takePhoto, finishDraft } = useSession();
  const confirmRemoval = useDraftRemoval(draft.id);
  return (
    <View style={styles.card}>
      <Text style={styles.body}>
        Rozfocená účtenka, {formatDate(draft.takenAt)} · {photoCount(draft.files.length)}
      </Text>
      <View style={styles.buttons}>
        <Button title="Hotovo" kind="primary" disabled={occupied} onPress={() => void finishDraft(draft.id)} />
        <Button title="Pokračovat (další část)" disabled={occupied} onPress={() => void takePhoto(draft.id)} />
        <Button title="Smazat" kind="danger" disabled={occupied} onPress={confirmRemoval} />
      </View>
    </View>
  );
};

const Waiting = ({ pending }: { pending: number }) => {
  const { wake } = useSession();
  const { running } = useSessionState();
  if (!offersSending({ running, pending })) return null;
  return (
    <View style={styles.card}>
      <Text style={styles.body}>{waitingLabel(pending)}</Text>
      <Button title="Odeslat teď" onPress={() => void wake()} />
    </View>
  );
};

type ArrowProps = { sign: string; label: string; month: string | null; onShow: (month: string) => void };

const Arrow = ({ sign, label, month, onShow }: ArrowProps) => (
  <Pressable
    accessibilityRole="button"
    accessibilityLabel={label}
    accessibilityState={{ disabled: month === null }}
    disabled={month === null}
    onPress={() => month !== null && onShow(month)}
    style={[styles.arrow, month === null && styles.unavailable]}
  >
    <Text style={styles.arrowText}>{sign}</Text>
  </Pressable>
);

const Categories = ({ overview }: Pick<MonthData, 'overview'>) => {
  const { categories } = overview;
  const extras = extraSums(overview);
  const fractions = barFractions(categories);
  if (categories.length === 0 && extras.length === 0) return null;
  return (
    <Section title="Podle kategorií">
      {categories.map(({ category, halere }, index) => (
        <View key={category}>
          <AmountRow name={categoryLabel(category)} amount={formatCzk(halere)} />
          <View style={[styles.bar, { width: `${fractions[index] * 100}%` }]} />
        </View>
      ))}
      {extras.map(({ label, halere }) => (
        <AmountRow key={label} name={label} amount={formatCzk(halere)} />
      ))}
    </Section>
  );
};

type HeaderProps = Occupied & { data: MonthData; inBottomBar: Draft | undefined; onShow: (month: string) => void };

const Header = ({ data, inBottomBar, occupied, onShow }: HeaderProps) => {
  const { month, previous, next, overview, drafts, pending } = data;
  const notes = monthNotes(overview);
  return (
    <View style={styles.header}>
      <KeyPrompt />
      {drafts
        .filter((draft) => draft !== inBottomBar)
        .map((draft) => (
          <DraftCard key={draft.id} draft={draft} occupied={occupied} />
        ))}
      <View style={styles.month}>
        <Arrow sign="‹" label="Předchozí měsíc" month={previous} onShow={onShow} />
        <Text style={styles.monthName}>{formatMonth(month)}</Text>
        <Arrow sign="›" label="Další měsíc" month={next} onShow={onShow} />
      </View>
      <Text style={styles.total} adjustsFontSizeToFit numberOfLines={1}>
        {formatCzk(overview.total)}
      </Text>
      {notes ? <Text style={styles.notes}>{notes}</Text> : null}
      <Waiting pending={pending} />
      <Categories overview={overview} />
      <Text accessibilityRole="header" style={styles.heading}>
        Nákupy
      </Text>
    </View>
  );
};

const ReceiptListRow = ({ receipt }: { receipt: ReceiptRow }) => {
  const { push } = useRouter();
  const { id, shop, date, takenAt, totalHalere, currency, status, error } = receipt;
  const isProblem = status === 'review' || status === 'error';
  return (
    <Pressable
      accessibilityRole="button"
      android_ripple={{ color: colors.line }}
      onPress={() => push({ pathname: '/receipt/[id]', params: { id } })}
      style={styles.receipt}
    >
      <AmountRow
        name={shop ?? 'Účtenka'}
        note={formatDate(date ?? takenAt)}
        amount={totalHalere === null ? '' : formatAmount(totalHalere, currency)}
      />
      <Text style={[styles.status, isProblem && styles.problem]}>{statusLabel(receipt)}</Text>
      {error ? <Text style={styles.status}>{error}</Text> : null}
    </Pressable>
  );
};

const DraftBar = ({ draft, occupied }: { draft: Draft } & Occupied) => {
  const { takePhoto, finishDraft } = useSession();
  const confirmRemoval = useDraftRemoval(draft.id);
  const count = draft.files.length;
  return (
    <>
      <Text style={styles.notes}>
        Vyfoceno: {photoCount(count)}. Je na {count === 1 ? 'ní' : 'nich'} celá účtenka?
      </Text>
      <Button title="Hotovo" kind="primary" large disabled={occupied} onPress={() => void finishDraft(draft.id)} />
      <View style={styles.buttons}>
        <Button title="Pokračovat (další část)" disabled={occupied} onPress={() => void takePhoto(draft.id)} />
        <Button title="Smazat" kind="danger" disabled={occupied} onPress={confirmRemoval} />
      </View>
    </>
  );
};

const BottomBar = ({ draft, occupied, onNew }: Occupied & { draft: Draft | undefined; onNew: () => void }) => {
  const { bottom } = useSafeAreaInsets();
  return (
    <View style={[styles.bottom, { paddingBottom: bottom + sizes.gap }]}>
      {draft ? (
        <DraftBar draft={draft} occupied={occupied} />
      ) : (
        <Button title="Vyfotit" kind="primary" large disabled={occupied} onPress={onNew} />
      )}
    </View>
  );
};

export const MonthScreen = () => {
  const { db, takePhoto } = useSession();
  const [wanted, setWanted] = useState<string | null>(null);
  const load = useCallback(() => loadMonth(db, wanted, localDate(new Date())), [db, wanted]);
  const { data, failed, settling, reload } = useLoaded(load);
  const { photographedDraftId } = useSessionState();
  const occupied = useOccupied() || settling;

  const photographNew = () => {
    setWanted(null);
    void takePhoto(null);
  };

  const failure = 'Přehled se nepodařilo načíst.';
  if (!data) return <NotLoaded text={failed ? failure : null} onRetry={reload} />;
  const inBottomBar = draftBeingPhotographed(data.drafts, photographedDraftId);
  return (
    <View style={styles.screen}>
      <MessageBar />
      {failed ? <LoadFailed text={failure} onRetry={reload} /> : null}
      <FlatList
        style={styles.screen}
        contentContainerStyle={styles.content}
        data={data.overview.receipts}
        keyExtractor={({ id }) => id}
        renderItem={({ item }) => <ReceiptListRow receipt={item} />}
        ListHeaderComponent={
          <Header data={data} inBottomBar={inBottomBar} occupied={occupied} onShow={setWanted} />
        }
        ListEmptyComponent={<Text style={styles.notes}>V tomto měsíci není žádná účtenka.</Text>}
      />
      <BottomBar draft={inBottomBar} occupied={occupied} onNew={photographNew} />
    </View>
  );
};

const card = { borderRadius: sizes.radius, padding: sizes.space, gap: sizes.gap };

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: sizes.space },
  header: { gap: sizes.gap },
  body: { fontSize: fonts.body, color: colors.text },
  heading: { fontSize: fonts.heading, fontWeight: '600', color: colors.text, paddingTop: sizes.gap },
  notes: { fontSize: fonts.body, color: colors.muted, textAlign: 'center' },
  prompt: { ...card, backgroundColor: colors.warning },
  card: { ...card, backgroundColor: colors.surface },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: sizes.gap },
  month: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  monthName: { flexShrink: 1, fontSize: fonts.title, fontWeight: '600', color: colors.text, textAlign: 'center' },
  arrow: { minWidth: 56, minHeight: 56, alignItems: 'center', justifyContent: 'center' },
  arrowText: { fontSize: fonts.total, color: colors.primary },
  unavailable: { opacity: 0.2 },
  total: { fontSize: fonts.total, fontWeight: '700', color: colors.text, textAlign: 'center' },
  bar: { height: 8, borderRadius: 4, backgroundColor: colors.bar },
  receipt: {
    minHeight: sizes.touch,
    paddingVertical: sizes.gap,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  status: { fontSize: fonts.small, color: colors.muted },
  problem: { color: colors.error, fontWeight: '600' },
  bottom: {
    gap: sizes.gap,
    paddingTop: sizes.gap,
    paddingHorizontal: sizes.space,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
    backgroundColor: colors.background,
  },
});
