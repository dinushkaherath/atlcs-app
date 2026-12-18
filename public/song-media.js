const mib=1024*1024;

export const songMedia={
  photo:{limit:5*mib,types:['image/jpeg','image/png','image/webp','image/heic','image/heif']},
  recording:{limit:25*mib,types:['audio/mpeg','audio/mp4','audio/wav','audio/aac','audio/webm','audio/ogg','audio/flac',
    'video/mp4','video/quicktime','video/webm']}
};

export const songMediaURL=(song,attachment)=>'/api/personal-song-media/'+encodeURIComponent(song)+'/'+encodeURIComponent(attachment);
export const communitySongPath=id=>'community-songs/'+encodeURIComponent(id);
