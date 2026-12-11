import { NewerDataError } from '../data/schema';
import { WrongStateError } from '../data/receipts';
import { CameraError } from '../queue/camera';
import { errorText } from './errorText';

const coded = (code: string) => Object.assign(new Error('User rejected permissions'), { code });

it.each([
  [new CameraError('Fotoaparát neodpovídá.'), 'Fotoaparát neodpovídá.'],
  [new WrongStateError(), 'S účtenkou to teď nejde udělat.'],
  [new NewerDataError(), 'Data jsou z novější verze aplikace. Aktualizujte aplikaci.'],
  [coded('ERR_USER_REJECTED_PERMISSIONS'), 'Povolte fotoaparát v nastavení telefonu.'],
  [coded('ERR_FAILED_TO_PICK_MEDIA'), 'Nepovedlo se.'],
  [new Error('SQLITE_FULL'), 'Nepovedlo se.'],
  ['text', 'Nepovedlo se.'],
  [null, 'Nepovedlo se.'],
])('%s -> %s', (error, expected) => {
  expect(errorText(error, 'Nepovedlo se.')).toBe(expected);
});
