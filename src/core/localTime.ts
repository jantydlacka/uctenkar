const digits = (value: number, length: number): string => String(value).padStart(length, '0');

/** `YYYY-MM-DD` in the zone of the phone. */
export const localDate = (time: Date): string =>
  [digits(time.getFullYear(), 4), digits(time.getMonth() + 1, 2), digits(time.getDate(), 2)].join('-');

/** `YYYY-MM-DDTHH:mm:ss` in the zone of the phone. */
export const localDateTime = (time: Date): string =>
  `${localDate(time)}T${[time.getHours(), time.getMinutes(), time.getSeconds()]
    .map((part) => digits(part, 2))
    .join(':')}`;
