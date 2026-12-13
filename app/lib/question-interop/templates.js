const TEMPLATES = {
    aiken: `Ibu kota Indonesia adalah ...
A. Bandung
B. Jakarta
C. Surabaya
D. Medan
ANSWER: B

Planet terdekat dengan Matahari adalah ...
A. Venus
B. Bumi
C. Merkurius
D. Mars
ANSWER: C
`,
    gift: `::Ibu Kota:: Ibu kota Indonesia adalah ... {
  =Jakarta
  ~Bandung
  ~Surabaya
  ~Medan
}

::Benar Salah:: Matahari terbit dari timur. {TRUE}

::Menjodohkan:: Pasangkan istilah berikut {
  =Fotosintesis -> Proses tumbuhan membuat makanan
  =Respirasi -> Proses pernapasan
}

::Esai:: Jelaskan penyebab terjadinya hujan. {}
`,
    moodle_xml: `<?xml version="1.0" encoding="UTF-8"?>
<quiz>
  <question type="multichoice">
    <name><text>Ibu Kota</text></name>
    <questiontext format="html"><text><![CDATA[Ibu kota Indonesia adalah ...]]></text></questiontext>
    <defaultgrade>1</defaultgrade>
    <answer fraction="0"><text><![CDATA[Bandung]]></text></answer>
    <answer fraction="100"><text><![CDATA[Jakarta]]></text></answer>
  </question>
  <question type="truefalse">
    <name><text>Benar Salah</text></name>
    <questiontext format="html"><text><![CDATA[Matahari terbit dari timur.]]></text></questiontext>
    <defaultgrade>1</defaultgrade>
    <answer fraction="100"><text>true</text></answer>
    <answer fraction="0"><text>false</text></answer>
  </question>
  <question type="essay">
    <name><text>Esai</text></name>
    <questiontext format="html"><text><![CDATA[Jelaskan penyebab terjadinya hujan.]]></text></questiontext>
    <defaultgrade>5</defaultgrade>
  </question>
</quiz>
`,
    blackboard: `Type\tQuestion\tA\tB\tC\tD\tE\tCorrect\tPoints
MC\tIbu kota Indonesia adalah ...\tBandung\tJakarta\tSurabaya\tMedan\t\tB\t1
TF\tMatahari terbit dari timur.\t\t\t\t\t\tA\t1
ESS\tJelaskan penyebab terjadinya hujan.\t\t\t\t\t\t\t5
`,
    csv: `\uFEFFTipe,Pertanyaan,Opsi A,Opsi B,Opsi C,Opsi D,Opsi E,Kunci,Bobot
PG,Ibu kota Indonesia adalah ...,Bandung,Jakarta,Surabaya,Medan,,B,1
TF,Matahari terbit dari timur.,,,,,,A,1
ESAI,Jelaskan penyebab terjadinya hujan.,,,,,,,5
`,
};

export function getInteropTemplate(format) {
    return TEMPLATES[format] || '';
}
