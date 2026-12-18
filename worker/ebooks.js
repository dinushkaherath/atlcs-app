import {ebookBooklets,ebookVolumes} from '../public/ebooks.js';
import {RequestError} from './common.js';

const publisherIds=new Set([...ebookVolumes,...ebookBooklets].filter(book=>book.publisher).map(book=>book.id));

export async function publisherEbook(id) {
  if(!publisherIds.has(id))throw new RequestError('This ebook could not be found.',404);
  throw new RequestError('This ebook is now available directly from the publisher. Update ACS and open Free ebooks.',410);
}
