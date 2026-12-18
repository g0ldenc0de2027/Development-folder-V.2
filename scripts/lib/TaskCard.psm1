#Requires -Version 7.6
Set-StrictMode -Version Latest

function Get-DfTaskCardAcceptanceText {
    param([Parameter(Mandatory)][AllowEmptyString()][string]$RawText)

    $section = '(?ms)^##[ \t]+{0}[ \t]*\r?\n(?<body>.*?)(?=^##[ \t]+|\z)'
    $headings = @(
        'При[её]мка',
        'Критерии[ \t]+при[её]мки',
        '(?:При[её]мка|Критерии[ \t]+при[её]мки)(?:[ \t]+|:[ \t]*)\S[^\r\n]*'
    )
    foreach ($heading in $headings) {
        $match = [regex]::Match($RawText, ($section -f $heading))
        if ($match.Success) { return $match.Groups['body'].Value }
    }
}

Export-ModuleMember -Function Get-DfTaskCardAcceptanceText
