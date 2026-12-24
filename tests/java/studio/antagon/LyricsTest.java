package studio.antagon;

import java.util.List;

public final class LyricsTest {
    private static void check(boolean value) {
        if (!value) throw new AssertionError();
    }

    public static void main(String[] args) {
        List<Lyrics.Line> lines =
                Lyrics.parse("[ar:Teste]\n[00:12.50]Primeira linha\n[00:05.00][01:02.25]Refrão\n[00:20.00]\n");
        check(lines.size() == 4);
        check(lines.get(0).at == 5 && lines.get(0).text.equals("Refrão"));
        check(lines.get(1).at == 12.5 && lines.get(1).text.equals("Primeira linha"));
        check(lines.get(2).text.isEmpty());
        check(lines.get(3).at == 62.25);
        check(Lyrics.index(lines, 4.9) == -1);
        check(Lyrics.index(lines, 5) == 0);
        check(Lyrics.index(lines, 15) == 1);
        check(Lyrics.index(lines, 30) == 2);
        check(Lyrics.index(lines, 99) == 3);
        check(Lyrics.parse("").isEmpty());
        check(Lyrics.sungLines(lines) == 3);
        List<Lyrics.Line> later = Lyrics.shift(lines, 8.5);
        check(later.get(0).at == 13.5 && later.get(0).text.equals("Refrão"));
        check(Lyrics.index(later, 13) == -1);
        check(Lyrics.sungLines(Lyrics.parse("letras.com")) == 0);
        check(Lyrics.searchTitle("Rap do Sharingan: Cuidado com os Meus Olhos (Nerd Hits)")
                .equals("Rap do Sharingan: Cuidado com os Meus Olhos"));
        System.out.println("LyricsTest ok");
    }
}
