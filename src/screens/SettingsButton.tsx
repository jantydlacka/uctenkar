import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, Text } from 'react-native';

import { colors, fonts, sizes } from './theme';

export const SettingsButton = () => {
  const { push } = useRouter();
  return (
    <Pressable accessibilityRole="button" onPress={() => push('/settings')} style={styles.button}>
      <Text style={styles.text}>Nastavení</Text>
    </Pressable>
  );
};

const styles = StyleSheet.create({
  button: { minHeight: sizes.touch, justifyContent: 'center', paddingHorizontal: sizes.gap },
  text: { fontSize: fonts.body, fontWeight: '600', color: colors.primary },
});
