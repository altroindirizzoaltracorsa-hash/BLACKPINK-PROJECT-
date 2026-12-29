-- READ ONLY. The owner: "Fallen angel has 3 tracks: fallen angel, heaven and
-- less than a lover". The catalogue says 2. The gap is the point: artist_tracks
-- is unique on (artist_id, name) and discovery folds a re-release into the row
-- it already has, so a song first seen as a SINGLE keeps the single's name and
-- never joins the EP -- which both inflates the singles and hollows out the
-- albums. CLAUDE.md names Less than a Lover as exactly that case.
--
-- So this prints the membership we hold for the releases on the chart, to see
-- how far it can be trusted before any merge/drop rule is written on top of it.
-- Catalogue metadata only, no fan data.
set default_transaction_read_only = on;

\echo '== tracks we hold per charted release =='
select t.album, a.name as artist, count(*) as tracks,
       string_agg(t.name, ' | ' order by t.name) as track_names
from artist_tracks t
join tracked_artists a on a.spotify_artist_id = t.artist_id
where t.album in ('Fallen Angel','DEADLINE','AMORTAGE','rosie','PRESS PLAY','ME',
                  'Alter Ego','BORN PINK','SQUARE UP','Rockstar','like JENNIE')
group by 1,2
order by tracks desc;

\echo ''
\echo '== where the chart''s 1-track "singles" sit in the catalogue =='
select t.name as song, a.name as artist, t.album as catalogue_album, t.album_release_date
from artist_tracks t
join tracked_artists a on a.spotify_artist_id = t.artist_id
where t.name in ('Less than a Lover','heaven','CLICK','ADDICTED','new trick','SaWaDiKa',
                 'JUMP','APT.','Rockstar','Sun Showers (From "The Angry Birds Movie 3”)')
order by a.name, t.name;
