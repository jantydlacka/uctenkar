import Constants from 'expo-constants';
import { Text, View } from 'react-native';

export default function Index() {
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
      <Text>{Constants.expoConfig?.name}</Text>
    </View>
  );
}
