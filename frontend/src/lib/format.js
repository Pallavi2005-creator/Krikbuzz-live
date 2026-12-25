export const clock = (time) => new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
export const bucketText = (bucket) => bucket.replace('-', ' to ').replace('11+', '11 or more');
export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
export const STATUS_TEXT = { live: 'In play', innings_break: 'Innings break', completed: 'Finished', scheduled: 'Starting soon' };
