import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useSession } from './hooks';
import { colors, fonts, sizes } from './theme';

/** Height to width, until the photo is loaded. */
const USUAL_RATIO = 4 / 3;

const ENLARGEMENT = 2;

// Android resizes a JPEG from a file to the size of its view and does not decode it again for a new
// size, so the photo is decoded for the enlarged size at once. RN supports `resizeMultiplier`
// (Libraries/Image/ImageProps.js), only its TypeScript types leave it out.
const DECODED_ENLARGED = { resizeMultiplier: ENLARGEMENT };

export const PhotoScreen = () => {
  const { file } = useLocalSearchParams<{ file: string }>();
  const { photoUri } = useSession();
  const { width: screenWidth } = useWindowDimensions();
  const { bottom } = useSafeAreaInsets();
  const [ratio, setRatio] = useState(USUAL_RATIO);
  const [enlarged, setEnlarged] = useState(false);
  const [missing, setMissing] = useState(false);
  const width = enlarged ? screenWidth * ENLARGEMENT : screenWidth;

  return (
    <ScrollView style={styles.screen} contentContainerStyle={{ paddingBottom: bottom }}>
      <Text style={styles.hint}>
        {missing
          ? 'Fotku nejde zobrazit. Vraťte se zpět a zkuste to znovu.'
          : `Klepnutím fotku ${enlarged ? 'zmenšíte' : 'zvětšíte'}.`}
      </Text>
      {missing ? null : (
        <ScrollView horizontal>
          <Pressable accessibilityLabel="Fotka účtenky" onPress={() => setEnlarged(!enlarged)}>
            <Image
              source={{ uri: photoUri(file) }}
              // A photo in its full size may be too large to draw.
              resizeMethod="resize"
              {...DECODED_ENLARGED}
              style={{ width, height: width * ratio }}
              onLoad={({ nativeEvent: { source } }) => setRatio(source.height / source.width || USUAL_RATIO)}
              onError={() => setMissing(true)}
            />
          </Pressable>
        </ScrollView>
      )}
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  hint: { padding: sizes.space, fontSize: fonts.body, color: colors.muted },
});
